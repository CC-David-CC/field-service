# Field Service on WebOS

The source is src/field-service at HeyPuter/everything revision 4942b165249ac1bec4109063cee242824877309e. The root MIT license, original dependency lock and bundled dependency notices accompany the project. Run npm ci, npm test -- --maxWorkers=2 --testTimeout=30000 and npm run build.

The .fieldservice file contains a versioned upstream backup, job visits, client associations and embedded job documents and receipts. webos/index.mjs mounts the Desktop document host. webos/editor.js uses its mountJsonProject and projectAttachments interfaces and the native offline store. Files enforces ownership and accepted revisions. The signed-in storage candidate generates portable project files from PostgreSQL and preserves original attachment bytes. Scheduling, local crew records and manual invoice and payment recording remain Field Service workflows. Live email and payment processing are separate service candidates. Shifts, Invoicing and Expenses have overlapping workflows. [Storage and rehearsal](server/README.md)

## Physical phone replay

1. Open Office → Field Service, create a test client and use Create → Job on the client's page. Give the job a title and date, then save. In Visits mark the scheduled visit done. Add a local inspection document.
2. Save as a .fieldservice file and close. Sign in again, open it through My files, find the job and check the date, completion and attached file. Edit the job instructions, save and reopen.
3. Try Save as at a separate occupied filename while editing and check both the pending changes and existing file.
4. In Anon create another client and save the temporary project. Reopen it from My files in the same tab, then confirm a fresh guest session has its own empty Files.
