# Third-Party Notices

Knowledge Hub includes third-party software that remains subject to its own license terms.

## Mem0

The directory `knowledge-hub-backend/mem0` contains a vendored snapshot of the [Mem0 project](https://github.com/mem0ai/mem0), upstream revision `79347c287a8fb59f814845267a36e9dd36bf7d96`. The included Python package metadata identifies `mem0ai` version `2.0.20`; the snapshot also contains separately versioned TypeScript packages, integrations, examples and skills.

Mem0 is licensed under the Apache License, Version 2.0. Its upstream copyright, license and notice files must remain intact when this repository or a derived distribution is redistributed. See [knowledge-hub-backend/mem0/LICENSE](knowledge-hub-backend/mem0/LICENSE) and any `LICENSE` or `NOTICE` files within its subprojects for the authoritative terms.

## Dependencies

Package-manager and container dependencies are not relicensed by Knowledge Hub. Their respective licenses and notices continue to apply. Distributors must produce and retain a complete dependency license inventory or SBOM for the exact package-lock and container image versions included in every release artifact.

## Release procedure

Before publishing a source release or image, run `pnpm run open-source:check`, review the generated dependency inventory/SBOM, and verify that no proprietary data, credentials, personal data or third-party assets without redistribution permission are included. This notice is not legal advice and does not replace the distributor's obligation to verify license compatibility.
