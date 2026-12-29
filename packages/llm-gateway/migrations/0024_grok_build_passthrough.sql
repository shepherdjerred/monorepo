-- Pass Grok Build's host on unread until an operator removes this entry. Otherwise it would be
-- decrypted as soon as a CA that permits it is deployed, before workstations trust that CA.
INSERT INTO connect_passthrough_hosts (host, reason)
VALUES ('api2.cursor.sh', 'Remove once every workstation trusts a CA that permits this host')
ON CONFLICT (host) DO NOTHING;
