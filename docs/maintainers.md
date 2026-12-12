# Maintainers: releasing and publishing the catalogue

A tag `vX.Y.Z` releases the extension and publishes its catalogue for Il Conto's browsers
(Il Conto's ADR-1357, [ADR-1358](adr/1358-the-catalogue-published-for-il-contos-browsers.md),
[`.github/workflows/release.yml`](../.github/workflows/release.yml)): every CI check; both store
builds, zipped; the catalogue (one signed pack per bundled adapter, `index.json` and its
minisign signature), checked to hold the zips' very adapters and verified with the public key
alone (`scripts/verify-catalogue.mjs` and `minisign -V -H`); then GitHub Pages at
<https://porelli.github.io/ilconto-extension/>, and the GitHub release made public once Pages
serves it. The catalogue is published at the tag, without waiting for the stores' reviews.
Il Conto compiles in that address (`DEFAULT_CATALOGUE_URL`) and `catalogue/minisign.pub`'s key
(`DEFAULT_CATALOGUE_KEY`). Only the job that signs reads the key, in the `release`
environment, whose required reviewer approves each release before it starts.

A release stops at once while `catalogue/minisign.pub` says `PLACEHOLDER`. The key was made
and committed on 2026-12-12, and v1.0.3 was released with it: the steps below are kept for a
new home or a new key.

## The first release, step by step

1. **Make the key** (you, on a trusted machine, outside the repository): an Ed25519 minisign
   key without a password.

   ```sh
   minisign -G -E -W -p minisign.pub -s ilconto-catalogue.key
   ```

   minisign 2 needs `-E`: without it it makes an SLH-DSA key, which neither this repository
   nor Il Conto reads (minisign 0.x has no `-E`, and its keys are Ed25519). `-W`: no password,
   as the release signs unattended (the merchants repository's ADR-0009 does the same).
   `node scripts/build-catalogue.mjs --new-key ilconto-catalogue` makes the same kind of pair
   (`ilconto-catalogue.key`, mode 600, and `ilconto-catalogue.pub`). Never commit the `.key`.
2. **Commit its public half** (you, or the operator from your `minisign.pub`): replace
   `catalogue/minisign.pub` with it, check the pair, and commit.

   ```sh
   cp minisign.pub catalogue/minisign.pub
   ILCONTO_CATALOGUE_KEY_FILE=ilconto-catalogue.key node scripts/build-catalogue.mjs --check-key catalogue/minisign.pub
   git commit -s -m "chore(catalogue): Commit the catalogue's public key" catalogue/minisign.pub
   ```

   Its second line is what Il Conto compiles in as `DEFAULT_CATALOGUE_KEY`.
3. **Publish the repository** (the operator): public on GitHub as `porelli/ilconto-extension`,
   with main and its history mirrored there.
4. **Make the `release` environment** (you, Settings › Environments › New environment):
   name `release`; tick **Required reviewers** and add yourself (and anyone else who may
   approve a release; leave "Prevent self-review" off if you approve your own tags); under
   **Deployment branches and tags** choose "Selected branches and tags" and add the tag rule
   `v*`. The required reviewer is part of the release's design: don't remove it.
5. **Set the secret** (you): in the `release` environment, **Add environment secret**
   `CATALOGUE_MINISIGN_KEY`, its value the whole text of `ilconto-catalogue.key` (both lines,
   `cat ilconto-catalogue.key`). There is no password secret. Then delete
   `ilconto-catalogue.key` from the machine, unless you keep an offline copy to sign by hand.
6. **Set the reviewers** (you, Settings › Secrets and variables › Actions › Variables): the
   repository variable `CATALOGUE_REVIEWERS`, the GitHub accounts that review what merges,
   comma-separated (for example `porelli`); every pack names them as its reviewers. Set
   `CATALOGUE_MAINTAINERS` too if the maintainers aren't the repository's owner.
7. **Turn on Pages** (you, Settings › Pages): Build and deployment › Source: **GitHub
   Actions**. GitHub then makes the `github-pages` environment, which deploys only from the
   default branch: in Settings › Environments › `github-pages` › Deployment branches and tags,
   add the tag rule `v*`, or the release's deploy is refused.
8. **Ask before outsiders' runs** (you, Settings › Actions › General): "Require approval for
   all outside collaborators".
9. **Tag the release** (the operator): with `package.json`, `manifests/firefox.json` and
   `manifests/chrome.json` at version `X.Y.Z` on main, and `vX.Y.Z` higher than every other
   `v*` tag (an older one stops):

   ```sh
   git tag -a vX.Y.Z -m "Il Conto extension vX.Y.Z"
   git push origin vX.Y.Z
   ```

10. **Approve it** (you, Actions › Release): once CI passed on the tag, the run waits for the
    `release` environment's review; approve it. The build signs, verifies and uploads, the
    deploy publishes Pages, and the release becomes public. Check it from anywhere:

    ```sh
    curl -fsSO https://porelli.github.io/ilconto-extension/index.json
    curl -fsSO https://porelli.github.io/ilconto-extension/index.json.minisig
    minisign -V -H -p catalogue/minisign.pub -m index.json -x index.json.minisig
    ```

Then Il Conto is given the address and the key: `DEFAULT_CATALOGUE_URL`
(`https://porelli.github.io/ilconto-extension/`) and `DEFAULT_CATALOGUE_KEY` (the second line of
`catalogue/minisign.pub`), in its `crates/datapacks/src/repositories.rs`.

## Rotating the key

Il Conto first: a release of it with the new `DEFAULT_CATALOGUE_KEY` (instances trust only the
key they were built with, and keep the adapters they have meanwhile). Then here: make the new
pair as in step 1, commit the new `catalogue/minisign.pub` and replace the secret
`CATALOGUE_MINISIGN_KEY` together (the release refuses a secret that isn't
`catalogue/minisign.pub`'s), and tag a release.
