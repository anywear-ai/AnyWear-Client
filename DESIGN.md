---
version: alpha
name: AnyWear Client
description: "Design system for the AnyWear Client. Token values are the Tailwind CSS v4.3.3 defaults that the linked utilities resolve to; the project declares no @theme layer, so a token name is a documentation role and not a CSS custom property."
colors:
  # Surfaces
  surface: "oklch(96.7% 0.003 264.542)"            # bg-gray-100, main app shell
  surface-auth: "oklch(98.5% 0.002 247.839)"       # bg-gray-50, auth shell
  surface-card: "#ffffff"                          # bg-white, cards and panels
  # Text
  on-surface: "oklch(21% 0.034 264.665)"           # text-gray-900, titles
  on-surface-body: "oklch(37.3% 0.034 259.733)"    # text-gray-700, body
  on-surface-muted: "oklch(55.1% 0.027 264.364)"   # text-gray-500, secondary
  on-surface-subtle: "oklch(70.7% 0.022 261.325)"  # text-gray-400, subtle
  # Primary action and selection
  primary: "oklch(51.1% 0.262 276.966)"            # bg-indigo-600
  primary-hover: "oklch(45.7% 0.24 277.023)"       # bg-indigo-700
  primary-soft: "oklch(96.2% 0.018 272.314)"       # bg-indigo-50, selected tint
  # Destructive
  danger: "oklch(57.7% 0.245 27.325)"              # bg-red-600
  danger-hover: "oklch(50.5% 0.213 27.518)"        # bg-red-700
  danger-text: "oklch(63.7% 0.237 25.331)"         # text-red-500, error copy
  danger-soft: "oklch(93.6% 0.032 17.717)"         # bg-red-100, failed badge
  danger-soft-text: "oklch(44.4% 0.177 26.899)"    # text-red-800
  # Status
  warning-soft: "oklch(97.3% 0.071 103.193)"       # bg-yellow-100, processing
  warning-soft-text: "oklch(47.6% 0.114 61.907)"   # text-yellow-800
  info-soft: "oklch(93.2% 0.032 255.585)"          # bg-blue-100, pending look
  info-soft-text: "oklch(42.4% 0.199 265.638)"     # text-blue-800
  caution-soft: "oklch(96.2% 0.059 95.617)"        # bg-amber-100, low credits
  caution-soft-text: "oklch(47.3% 0.137 46.201)"   # text-amber-800
  caution-icon: "oklch(76.9% 0.188 70.08)"         # text-amber-500
  positive-soft: "oklch(96.2% 0.044 156.743)"      # bg-green-100, credits available
  positive-soft-text: "oklch(44.8% 0.119 151.328)" # text-green-800
  positive-icon: "oklch(72.3% 0.219 149.579)"      # text-green-500
typography:
  body:
    fontFamily: "Inter, system-ui, Avenir, Helvetica, Arial, sans-serif"
    fontSize: 0.875rem
    lineHeight: 1.25rem
  body-compact:
    fontSize: 0.75rem
    lineHeight: 1rem
  body-base:
    fontSize: 1rem
    lineHeight: 1.5rem
  title-sm:
    fontSize: 1.125rem
    lineHeight: 1.75rem
  title-md:
    fontSize: 1.25rem
    lineHeight: 1.75rem
  title-lg:
    fontSize: 1.5rem
    lineHeight: 2rem
  display:
    fontSize: 1.875rem
    lineHeight: 2.25rem
rounded:
  md: 0.375rem      # controls
  lg: 0.5rem        # cards, dialogs
  xl: 0.75rem       # modal panels
  "2xl": 1rem        # chat bubbles and assistant cards
  full: 9999px      # pills, circular controls
spacing:
  "1": 0.25rem
  "2": 0.5rem
  "3": 0.75rem
  "4": 1rem
  "6": 1.5rem
  "8": 2rem
  "12": 3rem
components:
  page-surface:
    backgroundColor: "{colors.surface}"
  auth-surface:
    backgroundColor: "{colors.surface-auth}"
  card:
    backgroundColor: "{colors.surface-card}"
    rounded: "{rounded.lg}"
    padding: "{spacing.6}"
  dialog-panel:
    backgroundColor: "{colors.surface-card}"
    rounded: "{rounded.xl}"
  heading:
    textColor: "{colors.on-surface}"
    typography: "{typography.title-lg}"
  body-text:
    textColor: "{colors.on-surface-body}"
    typography: "{typography.body}"
  muted-text:
    textColor: "{colors.on-surface-muted}"
  subtle-text:
    textColor: "{colors.on-surface-subtle}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.surface-card}"
    rounded: "{rounded.md}"
    typography: "{typography.body}"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  selection-surface:
    backgroundColor: "{colors.primary-soft}"
    rounded: "{rounded.md}"
  button-destructive:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.surface-card}"
    rounded: "{rounded.md}"
  button-destructive-hover:
    backgroundColor: "{colors.danger-hover}"
  text-error:
    textColor: "{colors.danger-text}"
  badge-pending:
    backgroundColor: "{colors.info-soft}"
    textColor: "{colors.info-soft-text}"
    rounded: "{rounded.full}"
    typography: "{typography.body-compact}"
  badge-processing:
    backgroundColor: "{colors.warning-soft}"
    textColor: "{colors.warning-soft-text}"
    rounded: "{rounded.full}"
    typography: "{typography.body-compact}"
  badge-failed:
    backgroundColor: "{colors.danger-soft}"
    textColor: "{colors.danger-soft-text}"
    rounded: "{rounded.full}"
    typography: "{typography.body-compact}"
  credits-low:
    backgroundColor: "{colors.caution-soft}"
    textColor: "{colors.caution-soft-text}"
    rounded: "{rounded.full}"
  credits-low-icon:
    textColor: "{colors.caution-icon}"
  credits-positive:
    backgroundColor: "{colors.positive-soft}"
    textColor: "{colors.positive-soft-text}"
    rounded: "{rounded.full}"
  credits-positive-icon:
    textColor: "{colors.positive-icon}"
  input-field:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.on-surface-body}"
    rounded: "{rounded.md}"
    typography: "{typography.body}"
  chat-assistant-card:
    backgroundColor: "{colors.surface-card}"
    rounded: "{rounded.2xl}"
  chat-user-bubble:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.surface-card}"
    rounded: "{rounded.2xl}"
  tool-call-card:
    backgroundColor: "{colors.surface-auth}"
    rounded: "{rounded.lg}"
  approval-card:
    backgroundColor: "{colors.primary-soft}"
    rounded: "{rounded.lg}"
---

# AnyWear Client Design System

The design system of the AnyWear Client, a Tauri build of the AnyWear wardrobe and virtual
try-on app for desktop and mobile. It covers the auth routes (`/login`, `/register`,
`/verify`), `/dashboard`, `/wardrobe`, `/fitting-room`, the Settings Hub at `/settings` with
its `/settings/account`, `/settings/location` and `/settings/device` pages, and their shared
shells.

This document states the system the source defines, and it is the input to UI work. A
defect in the shipped UI belongs in a GitHub issue, not in this file.

## Overview

AnyWear is a quiet, light interface built around wardrobe and try-on photography: white
cards on gray page surfaces, dark gray text, compact controls, restrained feedback, and no
decoration that competes with the clothing.

- **Imagery carries the color.** Surfaces stay near-neutral so garments, base photos, and
  generated results supply the visual focus. Image and action hierarchy outranks any change
  to the primary color.
- **One light palette.** The system defines no dark variant, no theme switch, and no
  persisted theme preference.
- **Few color roles.** Indigo marks primary action, input focus, and image or outfit
  selection; red marks failure and destructive actions; yellow processing, blue pending,
  amber and green credit levels.
- **Two surfaces, one hierarchy each.** The Wardrobe manages the pieces themselves; the
  Fitting Room is where an outfit is composed — a room stages candidates in `To try on`, and
  one primary action either renders the ticked set (1 credit) or saves it without a look (0
  credits). A page names its own areas with one heading level per level: the tab title is the
  only `h1`, and each area is an `h2`.
- **Text and inline SVG carry the identity.** "AnyWear" renders as text in
  [AuthLayout](src/layouts/AuthLayout.tsx) and [MainLayout](src/layouts/MainLayout.tsx).
  There is no logo component and no icon library: icons are inline SVG, emoji, or text.
- **Tailwind utilities only.** [index.css](src/index.css) imports Tailwind, sets the body
  defaults and carries the global mobile touch layer described under
  [Components](#components); there are no CSS modules and no component stylesheet.

## Colors

[index.css](src/index.css) imports Tailwind with `@import "tailwindcss";`, and
[vite.config.ts](vite.config.ts) uses the Tailwind Vite plugin; [pnpm-lock.yaml](pnpm-lock.yaml)
pins **4.3.3**. There is no project `@theme`, no semantic custom color variable, and no
dark palette. The `--color-*` variables are framework defaults; the `colors` map in this
file's front matter restates the ones the system uses under documentation role names.

The body declares the literals `background-color: #f9fafb` and `color: #111827`. They are
separate from `bg-gray-50` and `text-gray-900`, whose v4 defaults are OKLCH. Use the pinned
default theme's own representation; do not substitute a v3 hex value.

| Role | Utility | Value (v4.3.3 default) |
| --- | --- | --- |
| Auth surface | `bg-gray-50` | `oklch(98.5% 0.002 247.839)` |
| App surface | `bg-gray-100` | `oklch(96.7% 0.003 264.542)` |
| Card, dialog, input | `bg-white` | `#fff` |
| Image overlay | `bg-black/50` | `#000` at 50% |
| Primary action | `bg-indigo-600`, hover `bg-indigo-700` | `oklch(51.1% 0.262 276.966)`, `oklch(45.7% 0.24 277.023)` |
| Selection and focus | `*-indigo-500` | `oklch(58.5% 0.233 277.117)` |
| Selected tint | `bg-indigo-50` | `oklch(96.2% 0.018 272.314)` |
| Title text | `text-gray-900` | `oklch(21% 0.034 264.665)` |
| Body text | `text-gray-700` | `oklch(37.3% 0.034 259.733)` |
| Secondary text | `text-gray-500` | `oklch(55.1% 0.027 264.364)` |
| Subtle text | `text-gray-400` | `oklch(70.7% 0.022 261.325)` |
| Borders and skeletons | `*-gray-200` | `oklch(92.8% 0.006 264.531)` |
| Input border | `border-gray-300` | `oklch(87.2% 0.01 258.338)` |
| Destructive action | `bg-red-600`, hover `bg-red-700` | `oklch(57.7% 0.245 27.325)`, `oklch(50.5% 0.213 27.518)` |
| Error text | `text-red-500` | `oklch(63.7% 0.237 25.331)` |
| Failed badge | `bg-red-100 text-red-800` | `oklch(93.6% 0.032 17.717)` / `oklch(44.4% 0.177 26.899)` |
| Processing badge | `bg-yellow-100 text-yellow-800` | `oklch(97.3% 0.071 103.193)` / `oklch(47.6% 0.114 61.907)` |
| Pending badge | `bg-blue-100 text-blue-800` | `oklch(93.2% 0.032 255.585)` / `oklch(42.4% 0.199 265.638)` |
| Low credits | `bg-amber-100 text-amber-800`, icon `text-amber-500` | `oklch(96.2% 0.059 95.617)` / `oklch(47.3% 0.137 46.201)` / `oklch(76.9% 0.188 70.08)` |
| Credits available | `bg-green-100 text-green-800`, icon `text-green-500` | `oklch(96.2% 0.044 156.743)` / `oklch(44.8% 0.119 151.328)` / `oklch(72.3% 0.219 149.579)` |

Status is never carried by color alone: every colored badge or message states its condition
in text.

## Typography

The body stack is `Inter, system-ui, Avenir, Helvetica, Arial, sans-serif`, declared in
[index.css](src/index.css). Inter is a preferred family name only: no bundled font,
`@font-face`, or download is configured, so the face depends on the host's installed fonts.
There is no display face and no project type token.

| Utility | Size / default line height | Role |
| --- | --- | --- |
| `text-xs` | 0.75rem / 1rem | Metadata, credit and history badges, mobile navigation, prompt counter |
| `text-sm` | 0.875rem / 1.25rem | Controls, helper text, history and outfit labels |
| `text-base` | 1rem / 1.5rem | Add-item action text below `sm` |
| `text-lg` | 1.125rem / 1.75rem | Fitting Room area headings, settings, and outfit-editor titles (`font-semibold`); auth and Add/Details titles (`font-medium leading-6`) |
| `text-xl` | 1.25rem / 1.75rem | Main brand (`font-bold`), loading and error headings (`font-semibold`), outfit heading |
| `text-2xl` | 1.5rem / 2rem | Fitting Room and wardrobe page headings (`font-semibold tracking-tight`) |
| `text-3xl` | 1.875rem / 2.25rem | Auth brand (`font-extrabold`) |
| `text-4xl` | 2.25rem / 2.5rem | Weather temperature (`font-bold`) |
| `text-5xl` | 3rem / 3rem | Weather emoji |

Weights in use are 400, 500, 600, 700, and 800. Three local exceptions exist and define no
new scale: `leading-relaxed` with `line-clamp-2` for weather advice, `uppercase
tracking-wider` for popular-city chips, and `text-[10px] leading-none` for the remove-image
control.

## Layout

Spacing follows Tailwind's default `--spacing` of **0.25rem**: `1` 0.25rem, `1.5` 0.375rem,
`2` 0.5rem, `3` 0.75rem, `4` 1rem, `6` 1.5rem, `8` 2rem, `12` 3rem. Half steps appear in the
room switcher and the try-on action (`py-1.5`).

| Area | Layout |
| --- | --- |
| Auth shell | `min-h-screen`, centered column, `py-12 sm:px-6 lg:px-8`; form `sm:max-w-md` (28rem); white card `py-8 px-4 sm:px-10` |
| App shell | Wrapper `min-h-screen bg-gray-100 sm:flex`; content column `flex min-w-0 flex-1 flex-col`; at and above `sm` a left column `sm:w-52` holds the wordmark, the four root destinations and the account cluster (`Account settings` and `Logout`) at its foot; below `sm` the fixed five-slot bar keeps the four destinations around the reserved centre slot for the photo plus; an `h-11` top row above the content carries the current root's section tabs or its label, with the chat entry at its right end; `main flex-1 px-4 pt-6 pb-24 sm:px-6 sm:pb-6 lg:px-8` |
| Fitting Room | `space-y-6 sm:space-y-8`; the room switcher is a white `rounded-xl border border-gray-200 p-3 shadow-sm sm:p-4` strip below the `h1`; the two areas are white `rounded-xl border border-gray-200 p-4 shadow-sm sm:p-6` sections; the base-photo and prompt cards sit in `grid grid-cols-1 gap-6 md:grid-cols-2`; the compose panel is `rounded-xl border border-indigo-100 bg-indigo-50/40 p-4 sm:p-6`; the wardrobe area grids `grid-cols-2 sm:grid-cols-3 md:grid-cols-4` |
| Wardrobe | grids `grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5` |
| Settings and dashboard | The Settings Hub and its pages are `mx-auto max-w-lg` (32rem) centered with `space-y-8`; the hub is one `rounded-lg border border-gray-200 bg-white shadow` list with `divide-y divide-gray-100` rows at `p-5`; each page's cards are white `rounded-lg shadow p-6`; dashboard `space-y-6`, details `sm:grid-cols-3` |
| Wardrobe and Fitting Room dialogs | fixed `inset-0`: Add/Details `z-10` with `sm:max-w-lg shadow-xl`; the Add dialog's photo list is one `rounded-md` row per photo in `space-y-2`, each with `border-gray-200` and `px-3 py-2`; the outfit dialog, the room-name dialog and the room-delete dialog are `z-50` with `max-w-lg w-full p-5 sm:p-6` (the room dialogs `max-w-md`) |

Main content runs full width to its maximum. Image proportions are fixed by role: garment
and base-photo frames use `aspect-[4/5]` with `object-cover`; history thumbnails keep 3:4;
generated results use a `max-h-[70vh] object-contain` area.

Below `sm` the main column reserves `pb-24` so the last card can scroll clear of the fixed
bottom navigation; the `sm` breakpoint returns `pb-6` for the desktop layout, which has no
bottom bar. `index.html` declares `viewport-fit=cover`, and the Android shell's
`MainActivity` pads its content view once for `systemBars | displayCutout | ime` — the CSS
therefore adds no `env(safe-area-inset-*)` of its own. One owner for the inset, no double
padding, and the keyboard covered by the same code path.

The two-level shell is the one [`stylist_chat_frontend.md` §7](https://github.com/anywear-ai/AnyWear-Meta/blob/main/architecture/fr-design/domain-and-workflow/stylist_chat_frontend.md#7-route--navigation) specifies; this file restates only the class names and measurements a UI change needs.

## Elevation & Depth

Depth comes from Tailwind's default shadow scale and a small z-index set. There is no
project elevation token.

| Utility | Default shadow | Used for |
| --- | --- | --- |
| `shadow` / `shadow-sm` | `0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)` | Cards and widgets |
| `shadow-md` | `0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)` | Wardrobe card hover |
| `shadow-xl` | `0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)` | Dialog panels |

Wardrobe cards gain `hover:shadow-md`. Overlays stack in three bands: `z-10` for the
Add/Details dialogs, `z-50` for the outfit dialog, the room-name and room-delete dialogs,
the password-change and delete-account dialogs, the Amplify bootstrap overlay, and the history image viewer. The `z-50` full-page `FullPageLoading` overlay is now the bootstrap
splash only. There are two full-page states, not one: that bootstrap splash, and the
blocking update-required screen, which replaces the whole shell — navigation included —
when the Service refuses this Client version. A profile read, a route-module wait and a
route-module failure are all in-page surfaces inside the content column, beside the
navigation. These three shadows are the whole elevation system; the document
format defines no token group for elevation, so it stays in prose.

## Shapes

Controls use `rounded-md` (0.375rem), cards and dialogs `rounded-lg` (0.5rem), modal panels
`rounded-xl` (0.75rem), and pills or circular controls `rounded-full`. Borders are 1px
(`border`); selected photos and items use `border-2`; selection adds `ring-1` or `ring-2`.

Border and ring color has no component sub-token in the document format, which accepts
`backgroundColor`, `textColor`, `typography`, `rounded`, `padding`, `size`, `height`, and
`width`. Those colors therefore stay here: `border-gray-200` for skeletons,
`border-gray-300` for inputs, and the `*-indigo-500` selection and focus family from
[Colors](#colors).

## Components

The system defines styling for these reusable pieces. It is not a component library: there
is no generic `Button`, `Input`, `Card`, `Badge`, or `Modal` component, and each screen
composes the utilities below.

| Piece | Styling |
| --- | --- |
| Primary action | `bg-indigo-600 text-white rounded-md`, hover `bg-indigo-700`; busy or unavailable states use native `disabled` with `disabled:opacity-50` and change the label |
| Secondary action | White surface with a gray border, paired with the primary action |
| Destructive action | `bg-red-600 text-white rounded-md`, hover `bg-red-700` |
| Card | `bg-white rounded-lg shadow`, `p-6` for page-level cards; `hover:shadow-md` where the card is a link or tile |
| Outfit card cover | The `aspect-[4/5]` cover of a saved outfit shows one of five states, in this precedence: a completed look with a signed `url` paints the image and the action reads `New look`; a `Pending` or `Processing` generation without a look paints an `animate-pulse` skeleton with `aria-busy="true"` and the action row reads `Generating…` with no button; a `Failed` last generation without a look paints `Last try-on failed` and the action reads `Retry`; a completed look whose `url` is null paints `Image unavailable` and the action reads `New look`; no generation at all (`latestGeneration` and `look` both null) paints the bundled placeholder graphic with the caption `No look yet` and the action reads `Generate look`. The two no-image states keep separate predicates and are never collapsed: the placeholder is a Client resource and makes no image request, while `Image unavailable` reports a completed generation whose signed URL is missing. A failed last generation keeps `Retry` while an older completed look stays painted, and the status badge stays beside the action. |
| History card actions | `bg-black/50` scrim over the card's image area only: an `absolute inset-0` child of the `relative aspect-[3/4]` media wrapper, revealed by pointer hover anywhere in the card or by focus within the overlay itself; the actions stay in the tab order and the accessibility tree while hidden, and Delete keeps the overlay visible while it swaps the action set in place for a confirmation (`Yes, Delete` / `Cancel`) rather than opening a dialog. The base-photo card takes the same in-place swap for its own `Delete this base photo?` question with `Yes, Delete` and `Cancel`, closes it on `Escape`, and keeps that question's overlay visible while it is open; its `Escape` handler sits on that card's media wrapper, which holds the focused answers, so a keydown from elsewhere in the selector leaves the question up. The card body — timestamp, status badge, item count, rating and any rating-failure sentence — is outside the overlay and stays visible and pressable while the actions are revealed |
| Dialog panel | White surface, `rounded-xl shadow-xl`, `z-10` for Add/Details and `z-50` for the outfit dialog, the Fitting Room's room-name and room-delete dialogs, the password-change and delete-account dialogs, the wardrobe delete confirmation and the history image viewer, whose panel is the image itself; dismissed by backdrop click and Escape, with focus moved into the panel on open and restored to the control that opened it on close. While any panel is open the page behind it does not scroll: the shared dialog hook hides body overflow on the first open panel and restores the previous inline value when the last one closes. |
| Text input | White surface with `border-gray-300` and `rounded-md`; focus moves the border to indigo and, in the dialogs, paints the 2px indigo ring inset where a scrolling form would clip an offset. |
| Status badge | `rounded-full` pill with `text-xs`, one of the pending, processing, or failed pairs from [Colors](#colors), always paired with text. The Add dialog's photo rows use the same pill for their step: the pending pair for `queued`, the processing pair for `preparing`, `reserving`, `uploading` and `confirming`, the failed pair for `failed`, and the app surface and body text colors (`bg-gray-100 text-gray-700`) for `created`. |
| Capture entry | The platform the app runs on decides the entries, and the window size never does. In the web build and the desktop client each photo surface renders one upload entry: the Fitting Room's Step 3 button `Upload`, the Add Item dialog's `Upload a file or take a photo` (multi-select), and the item details dialog's `w-16 h-16` dashed `+` tile named `Add image`. Each entry drives one `<input type="file">` with `accept="image/jpeg,image/png,image/webp"` and no `capture` attribute — hidden in the Fitting Room and in the item details dialog, `sr-only` under the Add Item dialog's label — so the click always opens the picker. In the Android app each of the three surfaces renders two entries beside each other: `Choose from library` (the same narrow list; multi-select only in the Add dialog) and `Take photo` (`accept="image/*"`, `capture="environment"`, one file). The `image/*` token is what makes wry open the system camera through `ACTION_IMAGE_CAPTURE`; the narrower library list only ever opens the picker, which is why the camera entry is the one that reaches a camera. Both Android entries stay visible while the other path is disabled or has just failed, so a cancelled or undecodable shot leaves the library one click away. A cancelled chooser (no file) shows no hint on either platform; a decode or format failure shows an inline message beside the entries. |
| Touch behaviour | [index.css](src/index.css) sets `touch-action: manipulation` on controls, `user-select: none` with `-webkit-touch-callout: none` on interactive shells and imagery, and restores `user-select: text` on inputs, textareas and `contenteditable` nodes; `overscroll-behavior-y: contain` stops the whole-page rubber band. Inside the Tauri shell [touch.ts](src/lib/touch.ts) additionally cancels `contextmenu` outside editable fields, covering the Android WebView long-press menu that CSS cannot close. |
| Selection card | `aspect-[4/5]` image with `rounded-lg`; unselected uses a gray border, selected uses an indigo border with `ring` and a text label. The base-photo card's image button and its action overlay share one `relative` media wrapper, so the overlay's box ends with the image: `absolute inset-x-0 bottom-0` with a `bg-gradient-to-t from-black/60 to-transparent` scrim, always visible below `sm` and hover- or focus-revealed at and above it, and a flat `bg-black/60` while its confirmation is open. While its DELETE is in flight the card reads `Removing…` and every delete control is disabled |
| Fitting Room `Wardrobe` area | The room's full active wardrobe: a white card holding one search input (`type="search"`, `rounded-md border-gray-300 px-3 py-1.5 text-sm`) and two `Select` controls labelled `Color` and `Material`, then `rounded-full` category chips (`bg-indigo-600 text-white` when pressed, `bg-gray-100 text-gray-700` otherwise) over a `grid-cols-2 sm:grid-cols-3 md:grid-cols-4` grid capped at `max-h-96` with its own scroll. The grid is one `role="group"` named `Wardrobe pieces`, and each card is the control: one `button type="button"` holding an `aspect-[4/5]` cover (`alt=""`), the piece name and its tag line, with `aria-pressed` and an accessible name that flips between `Add <name> to try on` and `Remove <name> from try on`. A staged card takes `border-indigo-600 ring-1 ring-indigo-600` and a `Selected` chip with a check glyph in its image corner, so the staged set is readable from this area alone and colour is never the only carrier; every tile shows `focus-visible:ring-2 focus-visible:ring-indigo-600` and is disabled while a staging request is out. Search filters the fetched list on the client; the request carries only `category`, `color` and `material`. |
| Fitting Room `To try on` area | A `divide-y divide-gray-100 rounded-lg border border-gray-200` list of staged rows inside one `role="group"` named `Staged pieces`, each `flex flex-wrap items-center gap-3 p-2.5` with a toggle tile — one `button` carrying an `h-12 w-12` thumbnail (`alt=""`) and the piece name, `aria-pressed`, an accessible name of `Select <name>` / `Selected <name>`, the `border-indigo-600 ring-1 ring-indigo-600` selected treatment and a `Selected` chip with a check glyph — plus the optional `Archived` pill (`bg-amber-100 text-amber-800`, `rounded-full px-2 py-0.5 text-xs`) and a separate red-text `Remove` named `Remove <name> from try on`, which is not a toggle. This is a toggle button group, never `role="radio"`: up to five of an unlimited staged set can be pressed at once. An archived row keeps its place with its tile disabled and its `Remove` enabled. The counter is one `rounded-full bg-gray-100 px-2 py-0.5 text-xs font-semibold` pill reading `N / 5`, beside the `aria-live` sentence `N of 5 selected`. |
| Room switcher | One white strip below the page `h1`: a `role="group"` named `Fitting rooms` of `rounded-full px-3 py-1 text-sm` buttons — the open room `bg-indigo-600 text-white`, the others `bg-gray-100 text-gray-700` — each followed by its staged count in `text-xs`; beside it `New room` (`bg-indigo-50 text-indigo-700`), `Rename` (`bg-gray-100 text-gray-700`) and `Delete` (`bg-red-50 text-red-700`), all `rounded-md px-3 py-1.5 text-xs font-medium`. Switching reports the room id only; `Rename` and `Delete` are disabled when no room is open. |
| `TryItOnSwitch` | The compose step's option, a `button` with `role="switch"` and `aria-checked`, named exactly `Try it on now (1 credit)`; its visible text is the same sentence, so the price of the on state is always readable. The track is `h-5 w-9 rounded-full` (`bg-indigo-600` when on, `bg-gray-300` when off) with an `h-4 w-4` white knob that slides between `translate-x-0.5` and `translate-x-4`. It changes only which primary action renders below it; it never changes which `To try on` rows are ticked. |
| Compose primary action | One full-width `w-full rounded-lg px-4 py-3 text-sm font-semibold` button whose identity the switch decides. On: `Generate try-on` with the statement `This uses 1 of your daily credits.`; off: `Save outfit` with `No credit is charged for saving an outfit.` The busy labels are `Generating...` and `Saving...`; the on state keeps `Credits Unavailable` for an unknown balance and `Out of Credits` for zero. Disabled paints `bg-gray-300 text-gray-500`; otherwise `bg-indigo-600` with `hover:bg-indigo-700`. Both identities are disabled with nothing ticked, and the off identity stays enabled at zero credits because it spends none. The on identity is also held while `GET /outfits/lookup` is in flight, so a ticked set cannot spend a credit before the matched-outfit confirmation has had its chance to render; the off identity is never held, because saving looks nothing up. |
| Save confirmation | The `role="status"` sentence the compose panel shows after `Save outfit`: it follows the state of the outfit the response returned, not the status code. A response carrying a look states that the combination matched an existing outfit and names it (`Matched an existing outfit — <name> already has a look for this combination.`); a response with no look says the set was saved with `no look yet` and that `Generate look` on its card renders it later. |
| Credit pill | `rounded-full px-3 py-1.5 text-sm font-medium`. A known balance is colored by remaining credits: green above 2, amber at 1–2, red at 0. With no profile (or a null balance) it states the unknown state instead of `0/10`: `bg-gray-100 text-gray-600`, the text `Credits unavailable`, and `aria-label="Daily credits unavailable"`. |
| Page-area route loading card | Rendered inside `MainLayout` and `AuthLayout` as the keyed `Suspense` fallback, sized to the content column (`rounded-xl border border-gray-200 bg-white px-6 py-12 text-center shadow-sm`), never `fixed` and never full-screen, so the navigation stays usable. `role="status"`; an `aria-hidden` spinner; the visible sentence `Loading {destination}...` where the destination is `dashboard`, `wardrobe`, `the fitting room`, `settings`, `account information`, `location settings`, `device settings`, `sign in`, `registration` or `email verification` (anything else is `page`). |
| Route error card | The in-page card for a route subtree whose module failed to load: `role="alert"`, `rounded-xl border border-gray-200 bg-white p-6 text-center shadow-sm`, heading `This page didn't load`, body `The page could not be loaded. Check your connection and reload the app.`, one `Reload` button and the router links `Back to dashboard` and `Back to wardrobe`. Reload is the only recovery control, because React caches a rejected `lazy()` promise and a remount re-throws; the links only navigate. |
| Update-required screen | The blocking full-page card shown in place of the whole shell when the Service refuses this Client version with `400 CLIENT_VERSION_UNSUPPORTED`: `fixed inset-0 z-50` on `bg-gray-100`, holding a `max-w-lg` white card with `rounded-xl border border-gray-200 p-6 text-center shadow-sm` and `role="alert"`. It states the required version and this build's version, then offers exactly one platform action: on the web build a `Reload` button that reloads the document; in the Android and desktop shells a read-only `text` field on `bg-gray-50` and `border-gray-300` whose value is the Releases page address, with one `Copy` button beside it, and the desktop variant also states that no desktop build is published. Nothing on it offers a retry, a wait, a pending state or a navigation, and when the Clipboard API is absent or rejects, `Copy` selects the field's whole value and the hint names the gesture instead of claiming the copy happened. |
| Profile notice | Inside `MainLayout` above the routed page, in normal flow and never full-page or `fixed`. Pending: a `role="status"` white notice with the sentence `Checking your profile...`. Failure, after the shared query policy's retries: a `role="status"` amber notice (`bg-amber-100 text-amber-800`) with `We couldn't load your profile. Some features may be unavailable until it loads.` and a `Retry` button that re-runs `GET /users/me` (disabled while fetching). It renders nothing once a profile exists, including when a cached profile survives a failed refetch, and it never replaces the navigation or the page. |
| Account settings control | The account cluster at the foot of the left column at `sm` and above: the circular gear beside the `Logout` button, a `NavLink` to `/settings`, `h-11 w-11 rounded-full`, `text-gray-500 hover:bg-gray-100 hover:text-gray-900`, `bg-indigo-50 text-indigo-700` while its route is open, an inline gear SVG that is `aria-hidden`, and the accessible name `Account settings`. The name is not `Settings` because the desktop navigation already carries a link with that name; the `Logout` button stays in the signed-in shell's chrome, because the release-gating session scenario clicks it. |
| Settings hub entry | The hub at `/settings` renders one ordered registry (`src/pages/settings/hubRegistry.ts`) — the single source for the list and its routes — as one `divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white shadow` list of `p-5` rows. A `live` route row is one `Link` with its title in `text-sm font-semibold text-gray-900`, its description in `text-sm text-gray-500`, a `text-gray-400` chevron, `hover:bg-gray-50` and `focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-600`; the `Log out` row is the same shape as a `button` calling the store's `logout()` and landing on `/login`. A `reserved` row is plain text — a `text-gray-500` title and a `text-gray-400` description — with no link and no button, so a slot that no module fills is inert rather than a dead destination. The order is `Account information`, `Location`, `Device`, `Log out`, `Fashion profile`, `Language`; the last two say `Not available yet.` |
| Account information summary | White `p-6` card titled `Your account`: `<dl>` rows labelled in the `text-xs … uppercase tracking-wider` style with values in `text-sm text-gray-900` — the display name, the masked email, and the masked phone **only when a phone is recorded** (with `phoneNumber: null` there is no phone row and no phone prompt anywhere in the summary). A `Linked accounts` block states `No third-party account is linked to this account.` for a non-federated session, and names each provider with a masked handle otherwise. One `Edit account details` primary action opens an in-place `p-6` card with `Display name` and `Phone number` inputs, `Save changes` and `Cancel`: the name is prefilled with the current one and the phone with the **full** stored value. A name that is blank or over 40 characters after trimming, or a phone outside 4–32 characters, is stated inline in a `role="alert"` on `bg-red-50 text-red-700` and sends nothing. A saved response replaces the cached profile, so the new name paints in the same paint with no refetch and no re-login. |
| Account mask | All masking happens at render, in the Client: the wire keeps the caller's own email and phone at full fidelity because this page prefills its edit form from them and `PUT /users/profile` echoes them back. `maskEmail` keeps the local part and domain and inserts `***` before the `@`, so `user@email.com` renders `user***@email.com`; `maskPhone` keeps the first three and last four characters with at least two stars between them, and a value of seven or fewer characters shows only its last two; `maskHandle` keeps the first two characters and masks the rest with `***`. The summary and the linked-accounts block render only the masked forms. |
| Password change dialog | `role="dialog"` with `aria-modal` and the shared dialog hook, a `rounded-xl bg-white p-5 shadow-xl sm:p-6` panel over `bg-gray-500/75`, titled `Change password`, with `Current password` and `New password` fields, `Cancel` and `Save password`. It calls Amplify's `updatePassword` with the caller's own token — never the Service — and the session survives. A wrong current password states `Your current password is not correct.` inline on `bg-red-50 text-red-700` and leaves the dialog open; `InvalidPasswordException` states the pool policy sentence (at least 8 characters with lower case, upper case, a digit and a symbol); a rate limit asks the person to wait; success closes the dialog and the page announces `Your password was changed.` in a `role="status"`. A session whose ID token carries a linked account renders no `Change password` entry and states the provider-managed note instead; a `NotAuthorizedException` on such a session replaces the dialog body with that same note. |
| Delete account dialog | The account page's `Delete account` action is `bg-red-600 hover:bg-red-700 text-white`. It opens a `role="dialog"` with `aria-modal` titled exactly `Delete account` over `bg-gray-500/75`, stating that the account, everything it holds and the login that reaches it are permanently removed. A `Type DELETE to confirm` text input gates the `Delete account permanently` action, disabled until the value is exactly `DELETE`; `Cancel` closes and sends nothing. A `204` ends the session locally — the persisted `CognitoIdentityServiceProvider.*` keys are removed and `signOut()` is not called, because the identity is already gone — and lands on `/login`. `409 ACCOUNT_WORK_IN_PROGRESS` keeps the panel open and states how many tasks and try-ons are still running and that nothing was deleted; `502 IDENTITY_DELETION_INCOMPLETE` keeps it open with a `Try again` action that re-sends the same request; `502 OBJECT_DELETION_INCOMPLETE` counts as a completed deletion, so the session ends and the browser lands on `/login`; `503` keeps the panel and says something else was using the account; a request that never reached the server says so, and the confirmation survives. |
| Weather states | Pending: a `role="status"` card with the visible label `Loading weather...` and `aria-hidden` pulse placeholders; no `Set Location` and no error card. 404: the `Set Location` card, whose action navigates to `/settings/location`. Any other failure: the sentence `Unable to load weather data. Please try again later.` and a `Retry` button that calls the query's `refetch()`; cached data stays on screen through a failed refresh. |
| Image cache | The Device page's white `p-6` card, titled `Image cache`, headed by one sentence: `Images you have already seen are kept on this device, up to a size limit, and reused instead of downloading them again.` Four counters in a `grid-cols-2 sm:grid-cols-4` description list — `Hits`, `Misses`, `Fallbacks`, `Too large` in the `text-xs … uppercase tracking-wider` label style over `text-lg font-semibold` values, showing an em dash until the cache has loaded. One usage sentence reads `N images stored · X MiB of Y MiB used` (singular `image` at one). One scope sentence states which counter lifetime the platform gives: `Counters are kept on this device. Cached images survive a restart.` on the desktop and Android builds, `Counters and cached images last for this page session only; a reload starts empty.` in the browser. The controls are a `Size limit` `select` (`rounded-lg border-gray-300 px-3 py-2 text-sm`, disabled until loaded) whose entries are `32`, `64`, `128`, `256`, `512` MiB natively and `32`, `64`, `128` MiB in the browser, and a `Clear cached images` secondary action that reads `Clearing…` while it runs. No error state is shown: every cache failure degrades to the network and is counted, never reported (ADR-0003 §7). |
| Unknown credit state | With no profile the Fitting Room disables its primary action, which reads `Credits Unavailable`, and states `Your credit balance is unavailable. Try-on is disabled until your profile loads.` The history section's retry blocker reads `Your credit balance is unavailable.` A known zero balance keeps `Out of Credits` and `Out of daily credits. Credits reset at midnight.` |
| Error message | `text-red-500` for field and inline errors; `role="alert"` for a failure the user must notice. A failed photo row states its cause in `text-xs text-red-500`. A refused base-photo delete states its sentence in `text-xs text-red-500` in a `role="alert"` paragraph after the card's media wrapper, so the action overlay never covers it. The wording follows the cause the Service reported: a 409 that names try-ons reads `This photo is used by N try-on(s). Delete it/them in History first.`, or `This photo is used by a try-on. Delete it in History first.` when the count is absent; any other 409 keeps the Service's own hint; a 403 and every other refused status keep the Service's `message` (`A shared system base photo cannot be deleted` for a system photo); a 5xx reads `Could not remove this photo (server error N). Try again.`; a request that never reached the server reads `Could not reach the server. Check your connection and try again.`; and a 404 reports nothing because the row is already gone and leaves with the refreshed list. A refused wardrobe item delete states its sentence in a `role="alert"` inside the Storage Box confirmation that sent it; the wording is recorded in the `Wardrobe item delete confirmation` row. A wardrobe item delete `404` is not a failure: the surface closes, the card leaves, and the page's dismissible `role="status"` notice reads `This item is no longer in your wardrobe, so it was removed from this list.`, beside the started re-tag's `Re-tagging started. Check back shortly.` A failed item update reads `Failed to update item` and a failed re-tag reads `Failed to start re-tagging`, each in a `role="alert"` paragraph above the details dialog's action row; a failed single-photo Add Item upload reads `Failed to upload image: <cause, else Unknown error>` in a `role="alert"` paragraph beside the batch summary. A failed rating save states its sentence in `text-xs text-red-700` directly under the stars that sent it — inside the result area's `Complete` card or the history card — in a `role="alert"` paragraph that takes no focus and adds no control; choosing a star again is the retry. |
| Outfit delete confirmation | Inside the edit dialog, the confirmation states the `generationCount` the Service reports and says the looks stay: `Delete this outfit? It has N try-on records. Its looks stay in your history. This cannot be undone.`, `1 try-on record` in the singular. A true zero, or a count the Service could not resolve, keeps `Delete this outfit? Its looks stay in your history. This cannot be undone.` A `Pending` or `Processing` generation disables `Confirm` and states the naming sentence `"<name>" has a try-on still running (<status>). Wait for it to finish, then delete the outfit.`; there is no delete-anyway control, and nothing is sent while the confirmation is open. A `404` still finishes the delete, because the row is already gone: the dialog closes and the page refreshes its list. A `409 GENERATION_IN_PROGRESS` keeps the dialog open with a `role="alert"` reading `Nothing was deleted: "<details.blocking[0].outfitName>" has a try-on still running (<details.blocking[0].status>). Wait for it to finish, then delete the outfit.`, and makes no claim about a cancelled generation or a returned credit. Any other status keeps the dialog open with `Delete failed with status N.`, or `Delete failed.` when the request never reached the Service. |
| Wardrobe item delete confirmation | The Storage Box card's `Delete <name> permanently` opens a page-level `role="dialog"` `aria-modal` panel titled `Delete this item permanently?` over a `bg-gray-500/75` backdrop; the item details dialog offers Archive and Restore only, so this panel is the one permanent-delete surface. Its body names the item — its name, then its category, then `This item` — and reads one of three states: `Reading the outfits that use <name>...` while the dependent-outfit preview is still being read; `<name> will be removed from the Storage Box. This cannot be undone.` when the Service counts no dependent outfit; or `Deleting <name> also deletes N outfits: the saved combinations are removed. Their try-on records and images stay in your history. This cannot be undone.` (`1 outfit` in the singular) once the whole preview is held. The complete preview is the enable condition: `Delete permanently` is disabled until every outfit the Service's exact `total` counts is present, so a partial list is never confirmable. The panel lists each dependent outfit with its try-on record count and a `Running` pill on any with a live generation; any such outfit disables the affirmative outright — there is no delete-anyway control — and states `<name> has a try-on still running. Wait for it to finish, then delete this item. There is no way to delete it now.` beneath the list. A preview that fails, or whose pages do not compose one list, keeps the affirmative disabled and states `The outfits that use <name> could not be listed, so this delete cannot continue.` in the body, with `The affected outfits could not be read, so nothing can be deleted yet.` and a `Try again` button that re-runs the whole read from the first page; a failed sweep is never retried behind the person. A refused `DELETE` states its sentence in a `role="alert"` beside the controls: a `409 ITEM_NOT_ARCHIVED` reads `Nothing was deleted: an item has to be in the Storage Box before it can be deleted permanently. Archive it first.`; a `409 GENERATION_IN_PROGRESS` names `details.blocking[0]`'s outfit and status as `Nothing was deleted: "<outfit>" has a try-on still running (<status>). Wait for it to finish, then delete this item.`; a 5xx reads `Could not delete this item (server error N). Try again.`; a request that never reached the server reads `Could not reach the server. Check your connection and try again.`; any other refused status keeps the Service's `message`, or reads `Could not delete this item.` when it sent none; and a 401 paints nothing because the interceptor is redirecting to `/login`. A `404` is a completed removal: the panel closes, the card leaves and the page's dismissible `role="status"` notice reads `This item is no longer in your wardrobe, so it was removed from this list.` A `502 OBJECT_DELETION_INCOMPLETE` closes the panel as a completed delete and leaves the same notice format for cleanup, `Item deleted. Its images are still being cleaned up in the background.` `Cancel` comes first and `Delete permanently` beside it; `Cancel`, the backdrop and `Escape` send nothing and return focus to the card's control. While the `DELETE` is out the affirmative reads `Deleting...` and every exit is inert, so one confirmation cannot issue two requests and no surface closes under a settling delete. A confirmed delete closes the panel, trims the row from every cached wardrobe list, re-reads the list once and moves focus to the `Wardrobe items` region, because the card that asked is gone. |
| Rating control | Five stars in a `div` with `role="radiogroup"` named Rate this result, each star a `button` with `role="radio"` and `aria-checked`; one tab stop with arrow-key selection; the focused star paints a 2px indigo ring (`focus-visible:ring-2 focus-visible:ring-indigo-500`); filled stars use `text-indigo-500` and outline stars `text-gray-300`, and the sentence uses `text-sm text-gray-600`. A chosen star shows `N of 5 selected` until the API holds it, then `Your rating: N/5` (`Your rating: N out of 5` for screen readers); a read-only rating is text (`Your rating: N/5`) with the stars as decoration. A failed save restores the stored stars through `echoResetToken` in place, without moving focus or remounting the widget. |
| Chat entry | The `Ask Stylist` action at the right end of the top row on both platforms: a `NavLink` to `/stylist`, a 20×20 inline speech-bubble SVG with a plus (`aria-hidden`), a 44px target (`h-11`) styled as a white indigo-text secondary action (`rounded-lg border border-gray-200 px-3 text-sm font-medium text-indigo-700 hover:bg-indigo-50`), the shared `focus-visible` ring, `aria-current="page"` with `bg-indigo-50` on `/stylist`, no unread badge and no in-progress dot, and the `Ctrl+/` (`Command+/`) accelerator published as `aria-keyshortcuts="Control+/"`. |
| Chat transcript | `src/pages/stylist/StylistPage.tsx` is the route-shaped page §4.1 names, mounted at `/stylist` inside the protected shell. It renders in one full-height column — `flex h-[calc(100vh-10.25rem)] min-h-0 flex-col sm:h-[calc(100vh-5.75rem)]` — holding the error banner, then the scrolling transcript, then the composer. The transcript is assistant-ui: `ThreadPrimitive.Messages` lists the messages, and each assistant message renders `MessagePrimitive.Parts` with three part components — `Text`, `Reasoning` and the tool-call fallback. No component folds a stream message: the parts are built by `@assistant-ui/react-ag-ui` from the AG-UI events the page's runtime receives. Assistant card: `mr-auto max-w-[85%] rounded-2xl rounded-bl-md border border-gray-200 bg-white p-3 shadow-sm` with `text-gray-900` reply text, carrying `data-message-role="assistant"` so a browser scenario never selects assistant-ui's internal classes. User bubble: `ml-auto max-w-[80%] rounded-2xl rounded-br-md bg-indigo-600 px-4 py-2 text-sm text-white`, plain text and never markdown, carrying `data-message-role="user"`. Empty state: `ThreadPrimitive`'s empty state renders `Ask your AI stylist for an outfit...` over three example prompts, each a `min-h-11 rounded-full border border-gray-200 bg-white px-4 py-2 text-sm text-gray-700` button that appends that prompt as a turn. Typing indicator: three `animate-bounce` dots on `bg-gray-400`, `aria-hidden`, rendered only while the runtime reports a run in progress — a parked run is not running, so a park shows no dots. Reasoning: the `Reasoning` part renders a `<details>` on `rounded-lg bg-gray-50 p-3`, `font-mono text-sm text-gray-500`, headed `🤔 Thinking...` while it streams and `💭 Reasoning` once complete; whether reasoning parts exist at all is `useAgUiRuntime`'s `showThinking` option, which the page feeds from `chatStore.thinkingVisible` (on by default), so hiding reasoning is the runtime's job and not a render-time filter. The reply text is rendered with basic markdown — `**bold**`, `*italic*`/`_italic_`, `- item` and `1. item` lists, a blank line between paragraphs and a single newline as a line break — by `src/components/stylist/ChatMarkdown.tsx`, which builds React elements only: no markdown dependency and no `dangerouslySetInnerHTML`, so `<script>` and `<img onerror=…>` in a reply paint as text and never as markup. While a text part streams, a `h-4 w-0.5 animate-pulse bg-gray-500` `aria-hidden` cursor sits after its text and is never part of the reply's characters. The transcript scrolls itself: `ThreadPrimitive.Viewport` owns the scroll container and follows new content (the surface declares no scroll affordance of its own). |
| Chat composer | `flex items-end gap-2 border-t border-gray-200 bg-white px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]`, so the field clears the mobile home indicator. The field is a `<textarea aria-label="Chat message">` (`min-h-11 w-full resize-none rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900`, indigo focus border) that auto-resizes as the person types and stops growing at four lines (44–96px, then it scrolls); Enter sends and Shift+Enter inserts a newline. `maxLength` is 1000 and a `text-xs text-gray-500` counter appears above 800. The send control is a `h-11 w-11` indigo button holding a 20×20 arrow icon with the accessible name `Send`; while a reply streams it holds an `animate-spin` ring instead and publishes `aria-busy`. **The send control and the Enter path are disabled in the same three cases** — the rule #446 fixed, re-expressed on the assistant-ui runtime rather than on a run machine: while the runtime reports a run in progress (`thread.isRunning`, which covers sending and streaming), while the run is parked on an interrupt of either reason (an approval card or a credential park), and while an ingress latch or terminal failure stands (`409 run_active`, `CLIENT_VERSION_UNSUPPORTED`, `401`/`403`, `422`). A parked run is not running, so the composer's unavailable state is driven by the open interrupt set, not by a stream the surface does not have. The send returns when the run settles and the open set empties, or when the conflict's `Reattach` read finishes; a `503` offers `Retry` and leaves the composer available, because retrying is a new turn. The field itself stays editable for drafting in every state, including a park, and a press while disabled sends nothing, so no keystroke is silently discarded. |
| Chat tool call card | One card per `toolCallId`, carrying `data-tool-call-id`: `my-2 rounded-lg border border-gray-200 bg-gray-50 p-3`, rendered as the `tools.Fallback` component of `MessagePrimitive.Parts`. It receives the tool part, never an event: the case `@assistant-ui/react-ag-ui` projects `TOOL_CALL_START`/`ARGS`/`END`/`RESULT` into. It names the tool and shows the input the part carries in a `text-xs text-gray-700` `<pre>`, or `The input is unavailable.` when it carries none, and prints a result beneath a divider when one arrived. Every state is text-labelled: `Running...`, `Waiting for your decision`, `Done`, `Rejected`, `Failed: the tool reported an error`. **The unknown state is gone**: the previous card could read `Result unknown — check before acting` because the old wire's receipt status distinguished "did not run" from "may have run", and an AG-UI `TOOL_CALL_RESULT` carries no receipt status. The card therefore states that the tool reported an error and never claims nothing happened — the weaker of the two readings, chosen because the stronger one is not provable on this wire. |
| Chat approval card | One card per open interrupt, carrying `data-approval-id`: `my-2 rounded-lg border border-indigo-200 bg-indigo-50 p-3`, rendered by `InterruptCards` from the interrupt set the runtime holds plus the run's journal. It states the producer's own sentence from the interrupt (the agent writes `approval required for <tool>`), the input the stream delivered for the interrupt's `toolCallId` when that tool part exists, or `The input is unavailable.` when it does not; a credential park (`anywear:authorization_required`) renders the same card with a sign-in sentence and **no** buttons, because the banner owns `Continue this conversation`. An approval park offers exactly two actions, `Approve` and `Deny`, each a 44px `h-11` target, both disabled while a decision is in flight so the card can never send two, and neither action is sent until every open interrupt of the park has an answer — the protocol and the agent both refuse a partial `resume[]`. On answer the card renders one of four settled sentences and never stays pressed: `Approved, waiting for the result`, `Rejected`, `This approval expired`, `No longer available`. A `role="status"` region inside the card names the change. A decision this surface recorded is persisted with the run pointer (`decidedApprovals`, written before the answer is handled) and **settles the card on the next mount from its first paint**, so a reload after a decision keeps the sentence the press produced; the record outlives the mount that pressed the action. The reconciliation read settles the cards the record does not know: an **approval** interrupt the journal still names whose approval `GET /chat/approvals` no longer lists has been decided or expired elsewhere, so the rebuilt card reads `No longer available` and sends no request on mount. A credential park is a fresh-sign-in request and is never in that list, so the read cannot settle it: its card keeps asking and the banner keeps `Continue this conversation`. |
| Chat error banner | Normal flow above the transcript, never `fixed`: `flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-sm`. Danger is `border-red-200 bg-red-50 text-red-700` with `role="alert"`; warning is `border-amber-200 bg-amber-50 text-amber-800` and info `border-gray-200 bg-gray-50 text-gray-700` with `role="status"`. One state per failure, each offering only the action it can act on: `409 run_active` (`Reattach` to the run the response names), a client-version refusal (danger, both versions named, no action — the shell replaces the surface), an ended session (danger, no action), `503` (`Retry`), a refused body (danger, no action), a failed reply (`Retry`), a dropped stream (`Reconnect`, which re-reads the run's journal from the adapter's cursor), a run parked on an approval (info tone with `role="status"`, **no action**, the sentence `A tool call in this reply needs your approval; press Approve or Deny on the card to continue.` — the card owns both controls, so the banner adds none), and a credential park (`Continue this conversation`, which submits the covered `resume[]` that acknowledges the fresh token). Both parks leave `Send` unavailable and state what each waits for. The `RunState` union and the `degraded` answer marker are gone with the run machine: the banner renders `ChatFailure`, which the page derives from the runtime's error, the adapter's latch and the open interrupt set. |
| Chat runtime and journal | `src/lib/chat/agent-adapter.ts` is the one `HttpAgent` subclass this application owns. It injects `Authorization: Bearer <token>` and `X-AnyWear-Client-Version: <client-version>` on every request, enforces the conversation's lowercase-UUID `threadId` and the turn key in `forwardedProps.turnId`, keeps the `409 run_active` and `400 CLIENT_VERSION_UNSUPPORTED` latches (recognising the refusal in both placements — the agent emits the versions at the top level, the Service nests them under `details`), and owns the journal. **Both journal reads use the events path's SSE replay-then-tail form** (`Accept: text/event-stream`), and they differ in where they stop: the **warm** reattach reads from the adapter's applied cursor and **tails to the run's terminator**, so a stream that dropped on a live run keeps receiving the answer rather than freezing at the committed prefix, while the **cold** rebuild reads from `after_seq=0` and **drains at the committed page** (a bounded quiet window). The drain bounds the wait for a run that is still going; a park does not bound the page. Each committed event carries its position in `metadata.anywear.seq`; the adapter deduplicates it and ignores the `: anywear-keepalive` comment while tailing, but **a journal read never moves the applied cursor** — only the live subscriber records positions as it applies them, and a warm reattach acknowledges only the last row it painted. **The warm read stops at the first `RUN_FINISHED`/`RUN_ERROR`, and the cold read continues past an interrupting `RUN_FINISHED`** so it covers every attempt a resume appended to the durable run, **stopping at a success `RUN_FINISHED`, a `RUN_ERROR` or the drain**. The events read's **JSON** page is used for one thing only: the run's `status`/`terminal` when a replay contains no terminator, which is the sweeper-expired case §8 records. The page performs the cold rebuild on a mount that has a persisted run pointer through the runtime's history adapter and **repaints a parked page (its last row an interrupting `RUN_FINISHED`) from the journal's last `MESSAGES_SNAPSHOT`, and every other page from the fold of its `TEXT_MESSAGE_*` events, one assistant message per non-empty text block (`src/lib/chat/journal-page.ts`), via `fromAgUiMessages`**, because no transcript is persisted locally. **`Reconnect` takes the warm path from the cursor: it keeps the connection banner and blocks sends until one read ends, then folds the committed suffix into the bubble already on screen — its text and any in-progress tool call, routed by `toolCallId` — replaces that bubble rather than adding one, appends the messages the journal introduced in journal order, paints once, and only then adopts the last row that changed the transcript. The runtime materializes no part for an empty text buffer, so a message whose start arrived without painted content has no bubble to continue: its replayed text opens a new bubble instead of merging into the previous reply. A clean end without a terminator is painted the same way with no JSON read; a park instead restores its `MESSAGES_SNAPSHOT` — or keeps the transcript when the live stream already applied that snapshot, which leaves the park's finish alone in the suffix — reconciles its named cards against `GET /chat/approvals`, keeps a credential card asking because that park is never in the approvals list, and adopts the interrupting `RUN_FINISHED` position. A failed read, a skipped paint or a failed paint leaves the banner and the cursor unchanged, so the next press retries the same suffix.** Interrupt parsing, `resume[]` assembly and submission live in `src/lib/chat/interrupts.ts`, the single helper ADR-0045 §10 asks for, and that module also reads the agent's denial marker (a `TOOL_CALL_RESULT` whose content is `{"denied":true}`), so a rebuilt card settles as `Rejected` without a stored record. |
| Chat focus ring | `focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2` on the composer, `Send`, both approval actions and the banner actions. The transcript, the banner and the reason blocks never clip these controls, so the chat surface uses the offset ring everywhere and never the inset variant. |

The History card actions row costs a second Components entry for one surface and restates
Tailwind's `focus-within` and `group-hover` utilities instead of naming a project token. It is
recorded because the reveal is the component's new interaction state, and an undocumented
interaction state is the larger cost. The overlay is contained rather than stacked: its box is
the media wrapper's padding box, and that wrapper's `overflow-hidden` clips a taller action stack
at the image edge instead of letting it spill onto the rating row. Containing the overlay puts it
before the card body in the DOM, so a card's tab and reading order runs actions, then timestamp,
badge, item count and rating.

The `Image cache` block is the cache's only visible surface, and it exists so a device can
answer "was this image served locally" without a debugger, a proxy or a test — the Android
evidence the cache owes is a read of these counters. Its two platform differences are stated
rather than offered: the counter lifetime sentence and the cap choices follow the store the
build selected, so the read-out never promises persistence the browser cannot keep.

The Settings Hub is a registry rather than a page, and that is the property the design keeps:
one ordered list of `live` and `reserved` entries is the single source for the hub's rows and
their routes, so a later issue promotes a `reserved` row and adds its module without touching
the hub, the account page or any Service contract. A `reserved` row is the smallest honest
form of a slot — text that names what has not arrived — because a link to a page that does not
exist would be a lie. Masking is the account page's other structural rule: identity facts stay
in Cognito, profile facts stay in the Service, and the mask is a render transform over both,
never a value the wire or the database carries.

Focus in the Wardrobe dialogs is a 2px indigo ring, defined per control rather
than inherited from a shared component: `focus:` on controls, `focus-within:` on the labels
that paint for AddItem's `sr-only` file inputs (the multi-select picker, and on Android the
camera input), `ring-offset-2` on buttons outside a clipping container, `ring-inset` where a
scrolling form or list would clip an offset, and `focus:border-indigo-500` on the text inputs
and the View select; `:focus` also paints on the panel's opening focus and on a pointer
click. The Add dialog's photo rows add two such controls, the per-row remove button and
`Retry failed`, both `focus:ring-2 focus:ring-indigo-500`. While a batch runs, the dialog
disables its file inputs and every per-row remove button so the row list cannot diverge from
the run's targets: the remove buttons keep those ring tokens and dim through
`disabled:opacity-50`, and the file-input labels dim with `opacity-50 cursor-not-allowed` while
keeping their `focus-within:` tokens. The dialogs set both a width and a
color, so the ring is indigo whatever the control's text color. A ring color without a ring
width is not a focus treatment, and a width alone falls back to `currentColor`, which does not
reliably contrast; both are set here. Other surfaces keep their own focus rules and are not
changed here.

The chat surface renders in normal flow and adds no overlay: it is never `fixed`, declares no
`z-*` utility of its own, and leaves the `z-10` Add/Details band and the `z-50` panel band
exactly as [Elevation & Depth](#elevation--depth) records them. It is the page of the
`/stylist` route, and the top-row `Ask Stylist` entry is its chrome, so the components above
are proved by their component tests and the route itself by the shell's browser scenario.
Its styling derives from this file alone — the tokens are the pinned Tailwind v4 defaults
recorded above, and the surface adds no palette, no custom duration and no CSS module. The
`Chat transcript`, `Chat composer`, `Chat tool call card`, `Chat approval card`, `Chat error
banner` and `Chat runtime and journal` rows are the implementable half of
[`stylist_chat_frontend.md` §4](https://github.com/anywear-ai/AnyWear-Meta/blob/main/architecture/fr-design/domain-and-workflow/stylist_chat_frontend.md#4-component-architecture);
`OutfitPreview` is deliberately absent because no merged revision emits outfit data and no
surface may depend on it.

**Two behaviours the previous surface had are deliberately not carried over**, because the
AG-UI wire cannot prove them and a weaker statement would be a lie dressed as a feature. The
per-answer `Some of this answer could not be read.` marker and its `Reload this answer`
control existed because the old fold held the frames it could not place; the AG-UI runtime
owns the projection now, so an event it does not know is stripped inside the library and the
surface never learns of it. The tool card's `Result unknown — check before acting` state
existed because the old wire's receipt status distinguished "did not run" from "may have
run"; an AG-UI `TOOL_CALL_RESULT` carries no receipt status, so an errored call reads
`Failed: the tool reported an error` and the card never claims nothing happened. Everything
the assistant-ui stack does carry — parts, tool states, reasoning, interrupts, the composer
rule and both ingress latches — is recorded above as shipped.

Motion uses Tailwind's defaults: `transition-*` utilities at 150ms with `cubic-bezier(0.4, 0,
0.2, 1)`, plus `animate-spin` for busy spinners and `animate-pulse` for skeletons. No custom
duration, easing, or animation library is defined.

## Do's and Don'ts

- Do keep garment, base-photo, and result imagery as the loudest element on every screen.
- Do reserve indigo for primary action, focus, and selection, and keep the status pairs
  meaningful and text-labelled.
- Do list a design token only when source resolves to its value. A proposed palette, font,
  scale, or geometry is not part of this system until it ships.
- Do record a framework default in its native representation, including OKLCH where the
  pinned default theme uses OKLCH.
- Do keep the fixed image proportions: `aspect-[4/5]` covers for garments and base photos,
  contain for generated results.
- Do pair every colored state with text, because color alone does not carry the meaning.
- Do name every control from its own text: `htmlFor`/`id` or a wrapping `<label>` for one
  control, `role="group"` with `aria-labelledby` (or `<fieldset>`/`<legend>`) for a group, and
  `sr-only` text or `aria-label` for an icon-only control.
- Don't describe a role such as "primary action" as a CSS custom property. The project
  declares no `@theme` layer, and the token layer is documentation.
- Don't add a color, font, spacing step, or radius without a source definition in the same
  change.
- Don't claim WCAG conformance, measured contrast, or device parity from source inspection
  alone.
- Don't give a terminal, non-dismissible state a way to wait, retry or navigate away: the
  update-required screen names one way to a new build and nothing else.
- Do keep the two heading levels apart on the Fitting Room: the tab is the only `h1`, and the
  areas named `Wardrobe` and `To try on` are `h2` with one purpose sentence each, because the
  area shares its name with the tab on purpose.
- Do mask an account value at render and keep the wire form full fidelity, so the edit form can
  prefill what the summary masks.
- Do keep a Settings Hub slot the person cannot use as plain text: a `reserved` row carries no
  link and no button.
- Do state the price on the action that is currently there. The switch changes the primary
  button and its credit sentence together; it never changes the ticks.
- Do paint a saved-without-look outfit with the bundled placeholder and `Generate look`, and
  keep `Image unavailable` for a completed generation whose signed URL is missing.
- Don't move a defect into this document. Fix it, or track it in a GitHub issue.
- Don't remove the `Logout` button from the signed-in shell's desktop chrome, and don't make
  sign-out take more than two steps: the release-gating session scenario clicks the desktop
  button, so removing it would change a cross-repository gate. The two-level shell keeps
  `Logout` in the left column's footer on desktop and reaches sign-out below `sm` through the
  Settings destination's existing `Log out` row, which is two steps.
