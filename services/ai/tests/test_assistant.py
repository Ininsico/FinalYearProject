"""Prove the assistant answers, and that the answer is short enough to speak.

Runs the same prompt shape the Flask route uses, against the real Groq model.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from dotenv import load_dotenv

load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env"))

from guard import Guard, GuardError
from llm import LLM, LLMError

SYSTEM = (
    "You are Fablet, a teaching assistant inside an instructor console. "
    "Answer in plain conversational speech: two to four short sentences, no markdown, "
    "no lists, no headings, no code blocks. If the question is about the course "
    "material you are given, ground the answer in it. If you do not know, say so "
    "briefly rather than guessing."
)

llm = LLM(Guard())

turns = [
    ("What is a finite automaton?", "A finite automaton is a five-tuple: states, an alphabet, "
     "a transition function, a start state and accepting states. It reads a string symbol by "
     "symbol and ends either accepting or rejecting it."),
    ("Why does the empty string matter in automata theory?", "The empty string tests whether a "
     "start state is also accepting, which is what makes epsilon transitions meaningful."),
]

print("=== multi-turn conversation ===\n")
history = []
for question, answer in turns + [("Can you summarise that in one sentence?", None)]:
    user = "\n\n".join(
        [f"{role.title()}: {text}" for role, text in history]
        + [f"Instructor asks: {question}", "Answer out loud in two to four sentences."]
    )
    try:
        reply = llm.chat(SYSTEM, user, temperature=0.6, max_tokens=600).strip()
    except (LLMError, GuardError) as exc:
        print(f"FAILED: {exc}")
        sys.exit(1)

    print(f"Q: {question}")
    print(f"A: {reply}\n")

    assert reply, "empty reply"
    assert len(reply.split()) <= 120, f"reply is too long to speak naturally ({len(reply.split())} words)"
    for marker in ("**", "##", "- ", "```"):
        assert marker not in reply, f"reply contains markdown: {marker!r}"

    history.append(("user", question))
    if answer:
        history.append(("assistant", answer))
    else:
        history.append(("assistant", reply))

print(f"guard usage: {llm.guard.snapshot()}")
print("\nASSISTANT CONVERSATION WORKS")
