-- Guest pass expiries are epoch milliseconds, which do not fit the 32-bit type
-- V20 declared: reading any stored pass back failed, so towns could not load.
-- SQLite cannot change a column type, so the table is rebuilt and copied row
-- for row. SQLite stored the full 64-bit values, so no expiry is lost.

create table towns_guest_pass_v21 (
    town_id text not null,
    guest_id text not null,
    granted_by text not null,
    expires_at bigint not null,
    primary key (town_id, guest_id)
);

insert into towns_guest_pass_v21 (town_id, guest_id, granted_by, expires_at)
select town_id, guest_id, granted_by, expires_at
from towns_guest_pass;

drop table towns_guest_pass;

alter table towns_guest_pass_v21 rename to towns_guest_pass;
