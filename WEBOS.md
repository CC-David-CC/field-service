# Field Service on WebOS

The source is src/field-service at HeyPuter/everything revision 4942b165249ac1bec4109063cee242824877309e. The root MIT license, original dependency lock and bundled dependency notices accompany the project. Run npm ci, npm test -- --maxWorkers=2 --testTimeout=30000 and npm run build.

The .fieldservice file contains a versioned upstream backup, job visits, client associations and embedded job documents and receipts. webos/index.mjs mounts the Desktop document host. webos/editor.js uses its mountJsonProject and projectAttachments interfaces and the native offline store. Files enforces ownership and accepted revisions. Signed-in Open and Save use the Field Service project catalog in PostgreSQL. Download generates the portable project. Existing named files use the same revision and visit rules. Original attachments retain their exact bytes. Scheduling, local crew records and manual invoice and payment recording remain Field Service workflows. Live email and payment processing are separate service candidates. Shifts, Invoicing and Expenses have overlapping workflows. [Storage and rehearsal](server/README.md)

## Physical phone replay

1. Open Management → Field Service, create a test client and use Create → Job on the client's page. Give the job a title and date, then save. In Visits mark the scheduled visit done. Add a local inspection document.
2. Save and close the project. Sign in again and use Open in Field Service. Check the visit date, accepted completion and attached file. Edit the instructions, save and reopen, then download the editable project.
3. Open the same managed project in two signed-in sessions. Save different instructions in one session, then try saving from the older session. Use Save as to preserve the older draft when the app reports the conflict.
4. In Anon create another client and save the temporary project. Reopen it from My files in the same tab, then confirm a fresh guest session has its own empty Files.
