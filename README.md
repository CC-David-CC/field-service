# Field Service for WebOS

Create jobs, schedule visits, record work completed, and manage quotes, invoices, and attachments. Launch **Office → Field Service**.

Save an editable `.fieldservice` project in **My files**. Reopen it from Files to continue work. Anon projects last for the current guest session. Print quotes or invoices and record payments manually.

With Node 24.22.3, run `npm ci`, `npm test -- --maxWorkers=2`, and `npm run build`. The JavaScript editor mounts in the WebOS Desktop document host. [Integration and review notes](WEBOS.md)

[Original HeyPuter source revision](https://github.com/HeyPuter/everything/tree/4942b165249ac1bec4109063cee242824877309e/src/field-service) · [MIT license](LICENSE) · [Third-party notices](public/legal)

Name the default branch and add branches in the branch bar. Each branch keeps its own customers, schedule, invoices, currency, and attachments. The branch report keeps recorded amounts in their original currencies. All branches save and reopen in one editable project.

Signed-in managers can assign saved visits from **Team visits**. A worker sees the schedule and notes for their assigned visit and records completion there. Reopen the manager's project from **My files** to see the accepted completion. Use **Disputed charges** on a job to record an extra and keep its withdrawal reason with the job.
