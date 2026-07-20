# EPGE - Ethereum Proposal Graph Explorer
<p class="a16k-lockup" >
  <a href="https://github.com/a16k-lab">
    <img src="https://github.com/a16k-lab/.github/blob/main/profile/assets/a16k-logo-512.png?raw=true" width="28" height="28" alt="a16k-lab logo" align="center">
    Built by <strong>@a16k-lab</strong>
  </a>
</p>

An interactive graph explorer for Ethereum Improvement Proposals (EIPs and ERCs).

- **Proposals graph**: every proposal is a node, colored by status (Final, Draft, Review, Last Call, Living, Stagnant, Withdrawn) and shaped by type (Core, Networking, Interface, ERC, Meta, Informational). Edges come from each proposal's `requires` frontmatter field.
- **Authors graph**: every contributor is a node, sized by contribution count, with edges connecting co-authors. Selecting an author lists everything they contributed.
- **Search and filters**: full-text search over proposals and contributors, plus status and type filters.
- **Spec reader**: the full spec of any proposal, rendered in-app with clickable cross-references.
- **Ask**: answers questions about the proposals fully offline. Exact answers for dependency, author, status, and counting questions come straight from the dataset and graph; conceptual questions are answered by a local retrieval engine that quotes and cites the relevant spec sections. No AI API or key involved.

## Quickstart

```sh
npm install
npm run data   # clones ethereum/EIPs and ethereum/ERCs, builds public/data and public/specs
npm run dev    # http://localhost:5173
```

`npm run data` can be re-run any time to refresh the dataset. Clones are cached in `.data-cache/`.

## Data freshness

While the app is served (`npm run dev` or `npm run preview`), a built-in service keeps the dataset fresh automatically:

- on server start, the dataset is refreshed if it is missing or older than 24 hours;
- afterwards it refreshes every 24 hours;
- refreshes are atomic (written to a temp location and swapped in), so the running app is never left without data mid-refresh;
- the app checks hourly for a newer dataset and shows a "New proposals available · Reload" button in the header when one lands.

For a static deployment without the dev/preview server, run `npm run data && npm run build` on a schedule instead (cron, launchd, or a GitHub Actions cron workflow).

## Build

```sh
npm run build    # typecheck + production bundle in dist/
npm run preview
```

The output is a fully static site: `dist/` plus the generated `public/data` and `public/specs` assets. Everything, including Ask, works without a backend.

## Data sources

- https://github.com/ethereum/EIPs
- https://github.com/ethereum/ERCs

---

Built by a16k labs.

## License

[Apache-2.0](LICENSE).
