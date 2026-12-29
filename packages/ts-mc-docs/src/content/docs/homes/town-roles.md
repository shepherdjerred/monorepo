---
title: Town roles
description: Choose members and Stewards to help run a town.
---

Town roles determine who can manage land, membership, and the treasury.

| Role          | What they can do                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------------------- |
| Mayor (owner) | Manage the town, rank members, transfer ownership, rename, and delete it.                                        |
| Steward       | Claim and unclaim land, set flags and claim trust, invite players, kick members, and withdraw from the treasury. |
| Member        | Build on shared land, deposit into the treasury, and expand or invite visitors when the town allows it.          |

Open **People and invitations** in `/town menu`. Select **Invite a member** to offer membership. An invited player can open the same page, choose the camp or town, and review joining or declining. The commands `/town invite <player>`, `/town accept <town>`, and `/town deny <town>` work directly.

Choose **Members and roles** and select a member to see available changes. Only the mayor can appoint a Steward or hand over the town. A Steward can remove a member. Members can leave with `/town leave`.

| Change                     | Review                | Confirm                  |
| -------------------------- | --------------------- | ------------------------ |
| Appoint a Steward          | `/town promote Alex`  | `/town promote confirm`  |
| Return a Steward to member | `/town demote Alex`   | `/town demote confirm`   |
| Remove a member            | `/town kick Alex`     | `/town kick confirm`     |
| Hand over the town         | `/town transfer Alex` | `/town transfer confirm` |

Use `cancel` in place of `confirm` to discard a review. If membership or land changes while the review is open, start again.

## Review treasury payments

Open **Town treasury** under **People and invitations** to see the current balance. Choose a deposit or withdrawal and enter a whole number of crystals. The review shows the town and the balance before and after the payment. Camps have no treasury.

Use `/town balance` to check funds in chat. To pay in 100 crystals, use `/town deposit 100` followed by `/town deposit confirm`. A mayor or Steward can use `/town withdraw 100` followed by `/town withdraw confirm`. If another payment changes the balance, review your amount again.

## Review invitations

In `/town menu`, choose **People and invitations**. The dashboard shows members, shared chunks, personal chunks, and the claim limit. Select **Invite a visitor** to let someone place and recover their own blocks, or **Invite a builder** to let them change existing unlocked blocks too. Choose an online player or enter the account of someone who has joined before. Review the duration and scope before confirming.

Leaders can open **Active invitations** to review who invited each player and when each invitation ends. Select a visitor or builder to review removal. A separate named grant or a friendship can still give access.

## Choose where homes go

Use `/town menu` to see what members can do. A town can require homes to use marked lots. Town leaders can mark a chunk with `/claim lot`, reserve it for shared use with `/claim reserve`, or clear the designation with `/claim open`. Review the change before using `/town rule confirm`.

See [Camps and towns](/homes/camps-and-towns/) for joining and transferring ownership, and [Claim settings](/homes/claim-settings/) for land access. Locks remain separate from town membership.
