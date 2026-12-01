# Field Service project storage

My files owns the project name, path, permissions and accepted revision. The server validates a submitted `.fieldservice` document and writes the changed facts in the Files transaction. Open and export reconstruct the document for the accepted revision. The editor keeps its existing portable format and branch order.

| Relation | Key and independent facts |
| --- | --- |
| `field_fact` | Owner, Files item, branch and record path, first edition. A leaf or container position is independent of every sibling position. Closing a fact's visibility period preserves the prior edition. A visit's ID scopes its service date and completion separately from its assignees. The invoice's job and visit references and the client's contacts remain separately ordered. |
| `attachment` | Owner, Files item, branch and relative path determine one original digest. The Files content store keeps the uploaded bytes once per digest. |
| `attachment_period` | Owner, Files item, branch, relative path and first edition determine when that original was attached. Removing a reference closes the period. A replacement needs a new relative path. |

The codec validates client links, quoted jobs, billed visits and payment-to-invoice links within each branch. Dates and currency amounts retain their precision. Field Service's portable currency format uses integer hundredths of the major unit. A Japanese yen amount must be divisible by 100 in that representation. PostgreSQL uses `bigint` for amounts and retains the portable editor's exact integer range.

The storage rehearsal replays both documents from the independent arborist ZIP through the signed Files runtime role. It compares the rebuilt fields and exact attachments, checks a rescheduled visit retains its ID, and verifies that rejected writes leave the current revision readable. London and Tokyo use the same record and attachment path IDs within independent branches.
