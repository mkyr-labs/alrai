# Alrai design

The look every screen and plugin uses. Owner decision, 2026-12-26.

## Layout
- Three columns. Left: a slim icon bar (Home, plugins, find plugins; settings and the AI status at the bottom). Middle: the open plugin. Right: the assistant panel, which can be closed.
- Top centre: one search-and-ask bar (Ctrl K). Top right: approvals with a count, the mic, and the panel toggle.
- Home is an overview of everything (its content is still to be designed).
- Settings: General, Appearance, AI Assistant (AI providers, Voice, Memory, Approvals, Personality), Plugins (one page each, plus Manage plugins), System (Privacy & data, Updates & about).

## Look: "Katana"
Inspired by a Japanese sword: tatami straw, black lacquer, one red cord, steel. Calm, sharp, little decoration.

| Token | Light | Dark | Used for |
|---|---|---|---|
| bg | `#E3DFCF` | `#0A0A09` | app background behind cards |
| canvas | `#FBFAF5` | `#131312` | cards, panels |
| line | `#DAD5C3` | `#292824` | borders, dividers |
| text | `#111110` | `#EEEBE1` | main text, main buttons |
| muted | `#5E5B4F` | `#A39F91` | dates, hints |
| faint | `#97927F` | `#6E6B61` | section labels, placeholders |
| chip | `#F1EEE5` | `#1B1A18` | quiet fills (labels, user messages) |
| cord (red) | `#C8102E` | `#E5383B` | attention only (see below) |
| steel | `#6E7880` | `#A7AFB6` | calendar events, quiet marks |
| matcha (green) | `#4A7A2A` | `#93B866` | done, ready |
| brass (amber) | `#A26F14` | `#D5A64C` | due soon |
| indigo (blue) | `#2D4E73` | `#86A9CF` | tips, links |

Soft fills are the colour at about 10% strength (light: `#FBE8EA`, `#ECEEEF`, `#EDF3E3`, `#F6EDD9`, `#E6ECF3`).

## Rules
- **Red means "needs you".** Only the logo star, counts on badges, "Needs your OK", the "now" line, "Overdue" and delete. Never for main buttons.
- **Main buttons are black** (ivory in dark mode) with one cut corner, top right, 7px. One main button per area.
- **Corners are sharp:** 3px for cards and big boxes, 2px for buttons, inputs, labels and switches.
- **No shadows.** Thin 1px lines separate things.
- **Texture:** a very faint vertical weave on the app background only, never on cards or text.
- **Dots are small diamonds** (status, section labels).
- **Text:** the computer's own font (Segoe UI Variable on Windows, San Francisco on Mac). No font files to licence. Titles tight and semibold; section labels small, uppercase, widely spaced.
- **Icons:** simple line icons, 1.8px stroke, round ends.
- **Spacing:** steps of 8px (4px inside tight parts).
- **Approvals** sit in a card with a 3px red bar on the left, the change shown as old → new, and buttons: do it (main), other option, cancel.
- Light and dark mode both ship. Users pick light, dark or match Windows in Settings → Appearance.
