// mobile/App.web.tsx
//
// Used to be a full PhotoLab-branded desktop marketing shell (two-pane
// layout, "Private, polished edits from your browser" copy, a feature
// grid). That copy described PhotoLab's own feature set and referenced the
// old onOpenEditor/onClose screen contract Step 25 replaced — none of it
// applies to PhotoPilot, and writing NEW marketing copy is a product
// decision this repo doesn't make. Web is a demoted target (plan/
// 05-milestone-1.md's D3): this just delegates to the same navigator-based
// root every other platform uses rather than carrying a stale, PhotoLab-
// specific shell that no longer typechecks against the real screens.
export { default } from './App';
