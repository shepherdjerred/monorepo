-- Guest building passes and town alliances (towns V20).
-- A pass lets one named player build on one town's shared claims until it expires;
-- an alliance extends the same guest rights to every member of the other town.
create table towns_guest_pass (
    town_id text not null,
    guest_id text not null,
    granted_by text not null,
    expires_at integer not null,
    primary key (town_id, guest_id)
);

create table towns_alliance (
    first_town_id text not null,
    second_town_id text not null,
    requested_by_town_id text not null,
    status text not null,
    primary key (first_town_id, second_town_id)
);
