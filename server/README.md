# Field Service project storage

The Field Service app catalog owns job project names and accepted revisions. Existing My files projects also retain their path and permissions. The server validates a submitted `.fieldservice` document and writes the changed facts in the Files transaction. Open and export reconstruct the document for the accepted revision. The editor keeps its existing portable format and branch order.

| Relation | Key and independent facts |
| --- | --- |
| `field_fact` | Owner, Files item, branch and record path, first edition. A leaf or container position is independent of every sibling position. Closing a fact's visibility period preserves the prior edition. A visit's ID scopes its service date and completion separately from its assignees. The invoice's job and visit references and the client's contacts remain separately ordered. |
| `attachment` | Owner, Files item, branch and relative path determine one original digest. The Files content store keeps the uploaded bytes once per digest. |
| `attachment_period` | Owner, Files item, branch, relative path and first edition determine when that original was attached. Removing a reference closes the period. A replacement needs a new relative path. |
| `visit_target` | The owner, Files item, branch, job and visit identify one assignment target. |
| `visit_assignment` | The assignment ID determines one target, project grant, worker, schedule digest and access period. At most one assignment for a target is active. Schedule changes and removal of the WebOS grant retire the assignment. |
| `visit_receipt` | The target, assignment, request ID and accepted Files reference each identify one signed completion. The Files revision supplies the actor, time and digest. |
| `charge_withdrawal` | The owner, Files item, branch, job and charge identify a withdrawal. The edition references the accepting Files revision. The decision digest binds the amount, reason, currency and supporting attachment reference. |

The codec validates client links, quoted jobs, billed visits and payment-to-invoice links within each branch. Dates and currency amounts retain their precision. Field Service's portable currency format uses integer hundredths of the major unit. A Japanese yen amount must be divisible by 100 in that representation. PostgreSQL uses `bigint` for amounts and retains the portable editor's exact integer range.

The storage rehearsal replays both documents from the independent arborist ZIP through the signed Files runtime role. It compares the rebuilt fields and exact attachments, checks a rescheduled visit retains its ID, and verifies that rejected writes leave the current revision readable. London and Tokyo use the same record and attachment path IDs within independent branches.

The owner assigns a saved visit from **Team visits** in either the catalog or an existing My files project. Both use the same job identity and scope. The assigned worker can see the visit schedule and notes for that specific assignment. **Complete visit** records it against the current accepted edition. A service identity with the same explicit membership and scoped grant can submit that command through the signed Files gateway. A stale edition, an expired or removed assignment, and an unrelated business are refused. A matching retry returns the existing receipt. The worker's accepted completion and service date remain in the job history.

Job owners can record a disputed charge and an optional attachment on the job. Save the dispute before withdrawing it. The owner records the withdrawal reason in a separate accepted edition. Disputed charges stay outside the issued invoice. Importing a finished file carries its claim history and is recorded as an import.

Account retirement preserves the accepted editions and their exact bases for signed visits and recorded charge withdrawals. The Files retirement helper compacts field and attachment visibility periods before removing private editions, so each retained digest and supporting attachment still resolves exactly. A worker with the current, unexpired visit grant can see their signed visit in **Team visits**. A service identity with that grant can retry its original command with the same request ID and base revision to get its receipt. The rest of the job book stays private. Pending assignments are removed, and revocation or expiration ends the recipient's access while preserving the signed receipt.
