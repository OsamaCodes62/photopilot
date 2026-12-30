// mobile/src/design/index.ts
// The only import surface for PhotoPilot's design tokens. Never import a sibling
// module directly — see ADR-003 §C1 for the directory contract, and
// plan/03-design-system.md §1 for why mobile/src/ui/theme (PhotoLab's dark-blue
// palette) is left untouched rather than retheme in place.
export * from './colors';
export * from './type';
export * from './layout';
export * from './elevation';
export * from './motion';
