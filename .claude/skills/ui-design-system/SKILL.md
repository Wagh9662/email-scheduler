---
name: ui-design-system
description: The Email Scheduler web app's design language (CSS variables, component classes, SVG icon sprite, spacing, breakpoints, modals, accessibility) and the mandatory desktop + mobile visual check. Use whenever you add or change anything in public/index.html, public/help.html, public/css/styles.css or UI markup built in public/js/*.js.
---

# UI design system

The front end is plain HTML + one stylesheet + vanilla JS (no framework, no build step).
- Markup: `public/index.html` (all screens and modals), `public/help.html`
- Styles: `public/css/styles.css` (single file)
- Shared UI helpers: `public/js/ui.js` → `window.UI` (`esc`, `icon`, `openModal`, `closeModal`, `closeAllModals`, `setFieldError`, `clearFieldErrors`, `showFormMessage`, `formatDate`, `debounce`, password checklist)

## Tokens (CSS variables)
Defined in `:root` at the top of `styles.css`, with a second `:root` "polish" block further down. Always use them, never hard-code a new colour.
- Surfaces/text: `--bg`, `--card`, `--text`, `--muted`, `--line`, `--line-strong`
- Brand: `--primary`, `--primary-dark`, `--primary-soft`, `--grad` (primary gradient)
- Status pairs: `--ok/--ok-soft`, `--warn/--warn-soft`, `--err/--err-soft`, `--info/--info-soft`
- Shape/depth: `--radius`, `--shadow`, `--shadow-lg`, `--ring` (focus ring)
The polish block overrides earlier rules (cards 18px radius, gradient primary buttons, glass topbar, modal blur). Add overrides there or next to the component; do not create a third theme layer.

## Components (reuse before inventing)
| Need | Classes |
|---|---|
| Button | `btn` + `primary` / `ghost` / `wa`; size `sm`, `xs`, `lg`; `full` = full width. Links styled as buttons: `a.btn` |
| Panel | `card`, `card-head` (with `h2` + icon) |
| Text input | `input` (also `textarea.input`, `input.mono`) |
| Input with leading icon | `<div class="input-icon"><svg class="i">…</svg><input></div>` |
| Password | wrapper `pw-wrap` + `<button class="eye-btn" data-eye="<inputId>" aria-label="Show password">` (ui.js handles the toggle) |
| Form field (main form) | `field` + `label-row`/`lbl` + `.field-msg`; error state `has-error` |
| Form field (modals) | `fl` > `label` + `.input` + `.field-msg`; error state `fl.has-error` |
| Field errors | Container id `f-<name>` → `UI.setFieldError(name, msg)`; `.field-msg.err/.warn/.ok` |
| Status label | `tag` + `ok` / `no` / `off` / `portal` / `money` / `state-*`; job status `badge` + `pending/sending/sent/failed/cancelled` |
| Header status | `pill` (+ `ok`/`err`, inner `.dot`) |
| Email chips | `chip-box` > `chip` (+ `bad`, `typo`) + `chip-input` |
| Toggle | `<label class="switch-row"><input type="checkbox"><span class="switch"></span>…</label>` (`locked` when disabled) |
| Segmented control | `segmented` > `seg` (`active`) |
| Popup | `modal` (backdrop) > `modal-card` (`narrow` for forms) > header, `modal-body`, `modal-foot` (`.spacer` pushes buttons right) |
| Notification | `toast(msg, 'ok'|'err'|'warn')` from app.js; markup `toasts` > `toast` |
| Empty list | `empty` with a large icon |
| Utilities | `hidden`, `muted`, `small`, `grid-2`, `hide-sm`, `full-w` |

## Icons
- Inline SVG sprite at the top of `public/index.html`: `<symbol id="i-NAME" viewBox="0 0 24 24">` inside a hidden `<svg><defs>`.
- Use: `<svg class="i"><use href="#i-NAME"/></svg>`; in JS: `UI.icon('NAME', 'extra-class')`. `.i.lg` = 28px.
- Icons are stroke icons (`fill: none; stroke: currentColor`); colour them with `color`.
- New icon: add one `<symbol>` (24x24, stroke paths, no fill) to the sprite. Check existing names first (mail, send, clock, calendar, clip, users, user, eye, eye-off, x, check, alert, info, trash, refresh, briefcase, external, search, wa, phone, qr, server, …). No icon fonts, no external images, no emoji as icons. `help.html` must carry its own copy of any symbol it uses.

## Spacing and type
- Base font 14px system stack; line-height 1.45. Headings in cards 16px/600–700. Labels 12.5–13px/600. Hints 12–12.5px `--muted`.
- Spacing scale in practice: 4, 6, 8, 10, 12, 14, 16, 20, 24px. Field gap 12–16px; card padding 22px 24px; button gap 8px.
- Radii: inputs/buttons 10px, cards 18px, modals 20px, pills/tags 999px.
- Numbers in counters: `font-variant-numeric: tabular-nums`.
- All UI text is English, short and plain.

## Breakpoints (max-width, desktop-first)
- `980px`: two-column layout → one column; list card no longer sticky; topbar padding shrinks.
- `860px`: Job finder card/actions reflow.
- `760px`: modal layouts (saved templates, SMTP grid → 2 cols, admin table) collapse.
- `640px`: main mobile rules: full-width buttons where needed, inputs 16px font (stops iOS zoom), toasts span the screen.
- `600px`: `grid-2` → one column, `hide-sm` hidden.
- `520px`: smallest: SMTP grid one column, invite row stacks, modals go full-screen.
- `min-width: 960px`: login hero panel shows.
Put new media rules next to the component they change, using one of these widths.

## Modal rules
- Open/close only through `UI.openModal(el, { beforeClose })` / `UI.closeModal(el)`; never toggle `hidden` directly. Backdrop click, `[data-close]` and Escape close the top modal; body scroll is locked while open.
- `modal-card` is a flex column with `max-height: calc(100vh - 40px)`; only `modal-body` scrolls (`overflow-y: auto`). Header and `modal-foot` stay visible. On phones the card is full-screen (`max-height: 100vh`, radius 0).
- Never let a modal grow the page or create a second scrollbar on the backdrop. Long lists inside a modal get their own `overflow-y: auto` + `min-height: 0` in a flex/grid parent.

## Accessibility checklist
- Every icon-only button has `aria-label` (and usually a `title`). Decorative SVGs need nothing; the sprite is `aria-hidden`.
- Every input has a visible `<label>` (or `aria-label`); errors go into the field's `.field-msg`.
- Keep `:focus-visible` rings (`--ring`); never `outline: none` without a replacement.
- Contrast: text on soft backgrounds uses the matching strong colour (`--err` on `--err-soft`).
- Tap targets ≥ 36px on mobile; inputs 16px font under 640px.
- `prefers-reduced-motion` already disables animations — keep new animations inside that rule's reach.
- Escape user data before `innerHTML` with `UI.esc()` (see `code-conventions`).

## Verification routine (required before any CSS/markup change is done)
1. `npm run dev` → http://localhost:3999 (in-memory DB + fake SMTP + demo data).
   - Super admin: `admin@test.local` / `Admin@123`
   - User with data: `priya@example.com` / `Demo@1234` (inactive user: `kuldeep@example.com`)
2. Check the changed screens at **1366x860** (desktop) and **390x844** (phone). Open every affected modal and both login roles if relevant.
3. No horizontal overflow: `document.documentElement.scrollWidth <= window.innerWidth` on every checked screen.
4. Take screenshots of both sizes and look at them (alignment, wrapping, truncated text, button rows).
5. Check the browser console has no errors.
6. Never ship CSS that was checked at only one size. If you added a new JS/CSS file, also add it to `SHELL` in `public/sw.js` and link it with `?v=` in `index.html` (see `release-and-deploy`).
