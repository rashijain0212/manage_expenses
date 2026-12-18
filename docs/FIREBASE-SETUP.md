# MoneySpace Firebase migration — Spark only

This is infrastructure preparation, not a functioning Firebase migration. The current site and refresh automation still use Sheets. Do not deploy these rules into a shared or existing ChaChing project.

## Provision a separate project
1. Create a new MoneySpace project in https://console.firebase.google.com/ with Analytics disabled. Confirm Spark and leave Cloud Billing unlinked.
2. Register a web app. Enable Authentication > Google and add the existing GitHub Pages origin host, `rashijain0212.github.io`, under Authorized domains.
3. Create the default Firestore Standard database in production mode. Choose a US location after checking the desired data residency; the location is permanent for that database.
4. Authenticate the Firebase CLI locally and verify the exact new project ID before deploying. Do not store credentials in this public repository.

```sh
npx firebase-tools login
npx firebase-tools projects:list
npx firebase-tools deploy --only firestore:rules,firestore:indexes --project YOUR_NEW_MONEYSPACE_PROJECT_ID
```

5. After the Firebase sign-in UI has been implemented and tested, sign in with the intended Google account and obtain its Firebase UID from Authentication > Users. Using the console, create the document `owners/<UID>` with a boolean field `enabled: true`. The rules require `enabled` to be true: setting it to false revokes access.
6. For the relay, enable the Email/Password provider, create one automation account, and create `automation/<its UID>` with `enabled: true` and `owner: <the owner's UID>`. Then turn off new sign-ups under Authentication > Settings > User actions. The automation account can reach finance data only; see `docs/FIREBASE-RELAY.md`.

## App integration still required
- Implement Firebase Google sign-in and memory-only auth/Firestore caching to preserve the existing privacy model. Update the content security policy for only the necessary Firebase endpoints; keep the service worker from caching private responses.
- Replace the Sheets reader with a Firestore data adapter preserving existing decoding and calculation semantics. Paths are listed in `docs/FIREBASE-RELAY.md`: finance collections, `months/<YYYY-MM>` for transactions, and `vault/<id>` (all beneath the user document).
- Design the vault with client-side authenticated encryption and a separate passphrase/key recovery plan. Store ciphertext only; never store the passphrase or plaintext in Firestore, logs, browser persistent storage or Git. Validate document size against the 1 MiB Firestore limit; large file storage is not implemented. Do not use Cloud Storage or Cloud Functions because this project must remain Spark.
- Existing daily finance refresh writes to Sheets. A direct Firestore writer must be implemented and authorized separately; browser sign-in does not grant an automation permission. Never commit service-account keys or grant broad unauthenticated write access.
- Migrate existing rows privately, check counts and balances, verify sign-out and account isolation, and test restore before switching the live app and disabling Sheets refresh. Retain the old sheet as a private backup until migration is proven.
- Verify rules with the emulator: unauthenticated denial, non-owner denial, cross-user denial, owner access, owner revocation, and rejection of non-Google sign-in. Only deploy after these checks pass.

No project ID, real user UID, financial data or credentials belong in this repository. No paid services are required for the proposed small-document database; Spark quotas still apply.
