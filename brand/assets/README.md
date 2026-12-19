# Telos web assets

The approved editable SVG master is unchanged. All icons derive from it. Small icons are scaled from the master, not separately redrawn. Wordmarks use outlined Lato Bold. Light/dark names refer to intended background. Glow is a colored border treatment, not a blurred effect.

Copy `web/` contents into your public directory (or adjust URLs). Add to HTML:

```html
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="alternate icon" href="/favicon.ico">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
```

Use `icons/telos.svg` for navigation, `logos/telos-light.svg` on light backgrounds and `logos/telos-dark.svg` on dark backgrounds. Manifest is a starter; a service worker and installability setup are application responsibilities.
