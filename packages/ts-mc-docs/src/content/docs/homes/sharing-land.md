---
title: Sharing land
description: Manage camp members, town roles, and access to claimed chunks.
---

Camp members and town members can share land, while personal chunks and locks keep access separate.

For a camp, see [Sharing a camp](/homes/sharing-a-camp/) to invite friends and choose personal or shared land. For a town, see [Town roles](/homes/town-roles/) to choose who can manage it.

## Give access to a chunk

Use `/claim info` while standing in a chunk to inspect it. An owner or assistant can use `/claim trust <player>` to give an outsider access there, and `/claim untrust <player>` to remove it. See [Claim settings](/homes/claim-settings/) for public access and protection options.

## Let friends build

Turn on the `friends` flag and the people you have added with `/friend` can build, open containers and use switches on your land, without being town members. `/claim flag friends true` sets it for the chunk you stand in, and `/claim friends on` sets it for every claim of your camp or town. On a personal chunk the resident's friends get access; elsewhere the owner's friends do. Friends never get teleport, homes or animal access, and `/claim friends off` closes the land again. See [Claim settings](/homes/claim-settings/).

Land access does not override a container's lock. See [Managing locks](/homes/managing-locks/) to share an individual container.
