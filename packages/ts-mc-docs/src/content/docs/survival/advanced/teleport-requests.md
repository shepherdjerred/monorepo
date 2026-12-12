---
title: Teleport to another player
description: Send, accept, and manage player teleport requests.
---

Use a teleport request when you and another player want to meet.

1. Use `/tpa <player>` to ask to visit them, or `/tpahere <player>` to ask them to come to you.
2. The recipient accepts with `/tpaccept`, or uses `/tpaccept <player>` to select a sender. `/tpdeny` declines the latest request; add a player name to select a sender.
3. Wait for the teleport to complete. Requests expire after one minute, so send a new one if the recipient misses it.

<div><storm-media data-manifest="/media/incoming-teleport-request/media.json"><figure><img alt="MapleFox requests a visit and the recipient sees Accept and Deny actions." src="/media/incoming-teleport-request/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>A teleport request arrives with actions to accept or deny the visit.</figcaption></figure></storm-media></div>
<p><a href="/media/incoming-teleport-request/annotated.webp" download>Download annotated image</a></p>

The requester sees the fare after the recipient accepts and pays for either direction after a successful trip. The trip counts toward the requester's surcharge. Requests have a ten-second sending interval. A combat tag or destination permissions can prevent travel. See [travel costs and timing](/survival/advanced/travel/).

Use `/tpacancel` to withdraw the requests you sent; each recipient is told. A player who [ignores](/community/chat-and-mail/) you never receives your requests.

Friends can skip the question: if you turn on `/friend settings tpa on`, a friend's `/tpa` is accepted for you. Friend auto-accept applies only to `/tpa`. See [friends commands](/commands/friends/).

Use `/tptoggle` to turn incoming requests off or back on. Turning them off clears incoming requests. Accept only requests from players you want to meet.
