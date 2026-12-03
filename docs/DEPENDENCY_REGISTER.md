# Dependency Register — VINXA LIVE

| Package Name | Installed Version | Purpose | Where Used | License | Maintenance Status | Reason for Inclusion |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `react` | 19.3.1 | UI component library | `apps/web` | MIT | Active | Industry-standard declarative UI runtime |
| `react-dom` | 19.3.1 | Browser DOM renderer | `apps/web` | MIT | Active | Required peer for `react` |
| `vite` | 8.4.1 | Frontend bundler & dev server | `apps/web` | MIT | Active | Fast ESM build & SSR module test loader |
| `@vitejs/plugin-react` | 6.3.1 | React JSX/HMR plugin for Vite | `apps/web` | MIT | Active | Official Vite React integration |
| `typescript` | 5.9.3 | Static type checking | Root / workspaces | Apache-2.0 | Active | Strict contract enforcement across backend & UI |
| `ws` | 8.23.1 | WebSocket server & test client | `backend` | MIT | Active | Lightweight RFC 6455 WebSocket engine |
| `eslint` | 10.16.0 | Code quality linting | Root | MIT | Active | Static bug and style enforcement |
| `@eslint/js` | 10.0.1 | ESLint core JS ruleset | Root | MIT | Active | Official ESLint recommended rules |
| `@playwright/test` | 1.65.2 | Browser E2E test automation | `scripts/run-e2e.mjs` | Apache-2.0 | Active | Real browser E2E verification |
| `jsdom` | 26.1.0 | DOM environment for frontend tests | `apps/web/tests` | MIT | Active | Fast headless component testing |
| `@types/node` | 22.20.7 | Node.js TypeScript definitions | `backend` | MIT | Active | Type safety for Node built-in modules |
| `@types/react` | 19.3.3 | React TypeScript definitions | `apps/web` | MIT | Active | Type safety for React components |
| `@types/react-dom` | 19.3.0 | ReactDOM TypeScript definitions | `apps/web` | MIT | Active | Type safety for ReactDOM |
| `@types/ws` | 8.18.2 | `ws` TypeScript definitions | `backend` | MIT | Active | Type safety for WebSocket gateway |

*Note: Backend HTTP routing, SQLite persistence (`node:sqlite`), cryptography (`node:crypto`), and unit testing (`node:test`) use Node.js 24 built-in modules to minimize external dependency footprint and supply-chain surface.*
