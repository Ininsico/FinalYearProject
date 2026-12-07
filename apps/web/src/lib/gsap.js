/**
 * @file The single GSAP entry point.
 *
 * @remarks
 * Registers the plugins exactly once, sets the shared easing, and re-exports what
 * the components need. Everything animated in the marketing surface imports from
 * here — never from `gsap` directly — so a plugin can never be used before it is
 * registered, and the default ease cannot drift between components.
 *
 * `ScrollTrigger` is also the reason `App.jsx` has a `ScrollManager`: route
 * changes and late-loading webfonts move every trigger position, and something has
 * to call `refresh()`.
 */
import { gsap } from "gsap"
import { ScrollTrigger } from "gsap/ScrollTrigger"
import { SplitText } from "gsap/SplitText"
import { MotionPathPlugin } from "gsap/MotionPathPlugin"

gsap.registerPlugin(ScrollTrigger, SplitText, MotionPathPlugin)

gsap.defaults({ ease: "power3.out", duration: 0.9 })

export { gsap, ScrollTrigger, SplitText, MotionPathPlugin }
