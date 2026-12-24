# Releasing the Pantalan Template Catalog

The Catalog ships independently of Pantalan as one GitHub Release asset, `catalog.json`. It contains the full Template definitions, SVG icons, and operator guides. Consumers never need to fetch individual Templates.

| Version | What it identifies |
| --- | --- |
| Catalog release version | The immutable GitHub Release tag for the whole Catalog, for example `catalog-v1.0.0`. Assign a new tag for each published snapshot. |
| `schemaVersion` | The format and compatibility contract, currently `1`. |
| Template `revision` | A revision of one Template, including its icon or guide. |
| `applicationVersion` | A Template's upstream application version. It need not change with a Template revision. |

## Prepare from a reviewed commit

Run in Bash from the repository. Set `REVIEWED_SHA` to the full commit SHA that passed review and CI, not a branch or `HEAD`. Use Node.js 22 or newer and the checked-in dependency lockfile. Stop on any failure.

```bash
set -euo pipefail
: "${REVIEWED_SHA:?Set the full reviewed commit SHA}"
sha=$(git rev-parse --verify "$REVIEWED_SHA^{commit}")
test "$sha" = "$REVIEWED_SHA"
work=$(mktemp -d)
git worktree add --detach "$work/source" "$sha"
asset="$work/catalog.json"
(
  cd "$work/source"
  npm ci
  npm run catalog:validate
  npm run catalog:generate -- --check
  npm run catalog:generate -- --output "$asset"
  cmp catalog.json "$asset"
)
sha256sum "$asset"
```

Review the generated JSON against the reviewed definitions, icons and guides. The `cmp` check ensures the exact bytes for upload match the reviewed `catalog.json`. Keep the commit SHA, the generated file, and its digest together for the release. The digest is useful for comparison, not proof of origin.

## Publish (maintainers only; not part of the rehearsal)

1. In `jimcru21/pantalan-templates`, [enable release immutability](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/establish-provenance-and-integrity/prevent-release-changes) **before** creating the release. Limit who can create or modify release tags and drafts. Use `jq` and a current GitHub CLI with `gh release verify-asset` and `isImmutable` support, and sign in with release permissions.
2. In the preparation shell, set `CATALOG_TAG` to a new `catalog-vMAJOR.MINOR.PATCH` tag that has never been used. Tag the reviewed commit and upload the one prepared asset to a draft:

   ```bash
   : "${CATALOG_TAG:?Set the new Catalog release tag}"
   tag=$CATALOG_TAG
   repo=github.com/jimcru21/pantalan-templates
   remote="https://$repo.git"
   existing=$(git ls-remote --tags "$remote" "refs/tags/$tag")
   test -z "$existing"
   git tag "$tag" "$sha"
   git push "$remote" "refs/tags/$tag:refs/tags/$tag"
   gh release create "$tag" -R "$repo" --verify-tag --draft \
     --title "$tag" --notes "Catalog snapshot from $sha." "$asset"
   ```

3. Before publishing, confirm the draft has only the `catalog.json` upload and that its bytes match the prepared file. Recheck that the remote lightweight tag points to the reviewed SHA:

   ```bash
   mkdir "$work/draft"
   gh release view "$tag" -R "$repo" --json isDraft,assets |
     jq -e '.isDraft and ([.assets[].name] == ["catalog.json"])'
   gh release download "$tag" -R "$repo" --pattern catalog.json --dir "$work/draft"
   cmp "$asset" "$work/draft/catalog.json"
   remote_sha=$(git ls-remote --exit-code --tags "$remote" "refs/tags/$tag" | cut -f1)
   test "$remote_sha" = "$sha"
   gh release edit "$tag" -R "$repo" --verify-tag --draft=false
   ```

4. Run the consumer checks below with the new tag before announcing it. Confirm the verified asset equals the prepared file and the locked tag still points to the reviewed SHA. [GitHub automatically signs a release attestation](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases) on immutable publication. It binds the release tag and commit to the GitHub repository and includes the asset digest. It does not certify safety or review quality. Never move a tag, replace a published asset, or reuse a release version; correct a bad release with a new reviewed snapshot and tag.

When done, remove the detached checkout with `git worktree remove "$work/source"` and clean up the temporary files once you no longer need them.

## Verify before accepting a Catalog

Choose the expected repository and exact release tag from trusted configuration or a maintainer announcement, not from metadata supplied by the download. Use GitHub CLI and `jq` in Bash. Set `CATALOG_TAG` to the expected tag and download to a fresh staging directory, not the live cache:

```bash
set -euo pipefail
: "${CATALOG_TAG:?Set the expected Catalog release tag}"
repo=jimcru21/pantalan-templates
tag=$CATALOG_TAG
stage=$(mktemp -d)
gh release view "$tag" -R "github.com/$repo" --json tagName,isDraft,isImmutable |
  jq -e --arg tag "$tag" '.tagName == $tag and .isDraft == false and .isImmutable == true'
gh release download "$tag" -R "github.com/$repo" --pattern catalog.json --dir "$stage"
file="$stage/catalog.json"
gh release verify-asset "$tag" "$file" -R "github.com/$repo" --format json > "$stage/evidence.json"
sum=$(sha256sum "$file")
jq -e --arg repo "$repo" --arg tag "$tag" --arg digest "${sum%% *}" '
  .verificationResult.statement |
  .predicateType == "https://in-toto.io/attestation/release/v0.1" and
  .predicate.repository == $repo and .predicate.tag == $tag and
  any(.subject[]; .name == "catalog.json" and .digest.sha256 == $digest)
' "$stage/evidence.json"
```

`verify-asset` verifies GitHub's signature and checks that the file digest appears in the attestation for the specified release. The final check uses only that verified output and requires the signed repository, tag, and named asset digest to match. Do not substitute a moving branch, `latest`, source archive, unsigned checksum, or attestation from another release. Reject altered bytes, wrong repository or tag, mutable releases, missing or invalid evidence, and downloads or verification that fail for any reason. Even with valid provenance, reject malformed or unsupported Catalog content; parse and validate staging before accepting it.

Only after all checks pass, atomically replace the cached Catalog with the verified bytes and record the accepted repository, tag and digest. On failure, discard the candidate, report the reason, and keep the last known-good cache. If there is no good cache, leave the Catalog unavailable. Refresh only affects the available blueprints: it must never change existing Apps, Databases, Volumes, Domains, or any other deployed resource.

## Rehearse locally

From the repository root, run `npm ci` and `npm test`. CI runs the same tests. To run just the release rehearsal:

```sh
node --test test/release.test.mjs
```

The rehearsal validates a dedicated fixture with `catalog:validate` and generates temporary files with `catalog:generate`. It compares two builds of the same inputs byte for byte, then changes the copied guide, regenerates, and asserts that the embedded guide and SHA-256 digest change. It does not touch the production Catalog, create tags, require GitHub credentials, or publish anything. This tests deterministic preparation and digest sensitivity, not hosted release immutability or attestation verification.
