# Telos design system

## Principles
Dark-first with full light-mode support. Use neutral surfaces, purple primary actions, and semantic accents sparingly (roughly 80/10/10). Keep the approved mascot unchanged; use the existing logo asset pack.

## Integration
Import `telos-theme.css` once at the application root. Set `data-theme="dark"` or `data-theme="light"` on the HTML element. Without an attribute the CSS defaults to light. Use `var(--background)`, `var(--surface)`, `var(--text-primary)` and other semantic tokens instead of hardcoded colors. JSON tokens are provided for tooling; CSS is the runtime reference.

## Brand palette
| Name | Hex |
|---|---|
| Purple | `#5B21B6` |
| Violet | `#7C3AED` |
| Cyan | `#06B6FF` |
| Amber | `#FF8A00` |
| Pink | `#FF308F` |
| Cream | `#FFF2E6` |
| Gray | `#64748B` |
| Green | `#10B981` |
| Yellow | `#FACC15` |

## Workflow semantics
| State | Brand color |
|---|---|
| Idle | Gray |
| Working | Cyan |
| Validating | Violet |
| Reviewing | Amber |
| Waiting | Yellow |
| Success | Green |
| Error | Pink |

## Components and accessibility
- Use neutral cards and borders, purple for primary buttons and selection, and semantic colors for status dots or progress indicators.
- Use `--status-*-text` for status labels, not raw bright brand colors. Always pair color with a label or icon. Verify WCAG contrast in actual component backgrounds, including tinted badges, hover and disabled states.
- Keep gradients for branding, splash screens and occasional activity indicators; avoid gradient-heavy boards.
- Suggested defaults (not previously approved): system sans-serif UI, monospace for code, 4px spacing base, 8px card radius. Preserve the existing logo wordmark.
- Do not introduce new brand colors or change semantic mappings without updating this guide and tokens.

## Agent guidance
Read this guide before changing UI. Reuse existing components and tokens. Check both themes, keyboard focus, contrast, and status labels before completing a UI change.
