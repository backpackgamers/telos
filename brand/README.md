# Telos brand

The logo, icons and palette for apps built on telos, such as a board. Nothing in this
repo uses them; they are kept here so every app copies from one place.

- [`design/`](design/README.md): the palette and styles. `telos-theme.css` has the colors,
  light and dark themes, and status colors. `TELOS-DESIGN.md` explains how to use them, for
  people and agents.
- [`assets/`](assets/README.md): the logo, icons, favicons and splash screens. Everything
  is made from `assets/master/telos.svg`.

To use them in an app, copy `design/telos-theme.css` and the contents of `assets/web/`
into it, and point the app's agent instructions at its copy of `TELOS-DESIGN.md`. Change
the files here first, then copy them again.
