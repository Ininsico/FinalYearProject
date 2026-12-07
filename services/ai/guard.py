"""Process-wide pacing and daily budgets for every model call.

This is the cost control, not the product limit. The Node API enforces a
per-account daily budget in Mongo; this guard enforces what the *process* may
spend, across all callers.

Configuration (read at import)
------------------------------
AI_MAX_REQUESTS_PER_MIN   20    -> min_interval = 60 / n, so 3.0s by default
AI_DAILY_REQUEST_BUDGET   500   -> refuses the next call past this count
AI_DAILY_TOKEN_BUDGET     600000

Behaviour that is easy to get wrong
-----------------------------------
* `acquire` holds the lock **across `time.sleep`**, so concurrent callers are
  fully serialized and each pays its own interval: N parallel requests take
  about N x min_interval, they do not share one slot.
* `pace=False` leaves `last_call` untouched. A live conversation uses it so a
  spoken turn neither waits for the batch interval nor resets that clock; the
  daily budgets still apply.
* Counting happens **after** the wait, and the budget checks happen **before**
  it. A refused call therefore does not move the pacing clock.
* `record` is only called on a successful HTTP reply, so failed calls consume
  request budget but not token budget.
* One call can push `tokens` past the budget; the check gates the *next* call,
  because a response cannot be un-spent once it has arrived.
* State is in-process only. A restart resets the day's counters and the pacing
  clock.

The day rolls at UTC midnight, in `acquire` only - `snapshot` does not roll, so a
report taken just after midnight may still show the previous day's counts.
"""

import os
import threading
import time
from datetime import datetime, timezone


class GuardError(Exception):
    """Raised when a call would exceed pacing or a daily budget.

    Carries `.status` (429) so `app.py` can map it straight to a response.
    """

    def __init__(self, message, status=429):
        super().__init__(message)
        self.status = status


class Guard:
    """Intercepts every LLM call: spaces them out, caps them per day, and
    tracks token spend, so the AI can never run away past its limits."""

    def __init__(self):
        per_minute = int(os.environ.get('AI_MAX_REQUESTS_PER_MIN', '20'))
        self.min_interval = 60.0 / max(1, per_minute)
        self.daily_request_budget = int(os.environ.get('AI_DAILY_REQUEST_BUDGET', '500'))
        self.daily_token_budget = int(os.environ.get('AI_DAILY_TOKEN_BUDGET', '600000'))
        self.lock = threading.Lock()
        self.day = self._today()
        self.requests = 0
        self.tokens = 0
        self.last_call = 0.0

    @staticmethod
    def _today():
        return datetime.now(timezone.utc).strftime('%Y-%m-%d')

    def _roll_day(self):
        today = self._today()
        if today != self.day:
            self.day = today
            self.requests = 0
            self.tokens = 0

    def acquire(self, pace=True):
        """Reserve one LLM call, waiting for the pacing interval if needed.

        `pace=False` skips the spacing wait while still counting against the daily
        budgets. The interval exists to stop batch lesson generation from
        hammering the provider; a live conversation cannot wait three seconds
        between turns, and a human supplies the spacing naturally.
        """
        with self.lock:
            self._roll_day()
            if self.requests >= self.daily_request_budget:
                raise GuardError(
                    f'Daily AI request budget reached ({self.daily_request_budget}). Try again tomorrow.'
                )
            if self.tokens >= self.daily_token_budget:
                raise GuardError(
                    f'Daily AI token budget reached ({self.daily_token_budget}). Try again tomorrow.'
                )
            if pace:
                wait = self.last_call + self.min_interval - time.monotonic()
                if wait > 0:
                    time.sleep(wait)
                self.last_call = time.monotonic()
            self.requests += 1
            return self.requests

    def record(self, tokens):
        with self.lock:
            self.tokens += max(0, int(tokens or 0))

    def snapshot(self):
        with self.lock:
            return {
                'day': self.day,
                'requests': self.requests,
                'requestBudget': self.daily_request_budget,
                'tokens': self.tokens,
                'tokenBudget': self.daily_token_budget,
                'minIntervalSeconds': round(self.min_interval, 2),
            }
