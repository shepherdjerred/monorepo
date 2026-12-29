<?php

declare(strict_types=1);

require dirname(__DIR__) . '/addon/Storm/Forum/Service/StaffStats.php';
use Storm\Forum\Service\StaffStats;

$check = static function (bool $condition, string $message): void {
    if (!$condition) {
        throw new RuntimeException($message);
    }
};
$check(StaffStats::playerPath('XiguaJerred') === '/api/staff/players/XiguaJerred/moderation', 'Player name route');
$check(StaffStats::playerPath('00112233-4455-6677-8899-aabbccddeeff') !== null, 'UUID route');
$check(StaffStats::evidencePath('00112233-4455-6677-8899-aabbccddeeff', '0') === '/api/staff/evidence/00112233-4455-6677-8899-aabbccddeeff/chunks/0', 'Evidence route');
$check(StaffStats::evidencePath('00112233-4455-6677-8899-aabbccddeeff', '9007199254740991') !== null, 'Largest safe chunk index rejected');
foreach (['-1', '01', '9007199254740992', '0/../../raw'] as $chunk) {
    $check(StaffStats::evidencePath('00112233-4455-6677-8899-aabbccddeeff', $chunk) === null, 'Unsafe evidence chunk accepted');
}
foreach (['../raw', 'foo%2Fraw', 'https://example.com/', 'x?next=raw', '00112233-4455-6677-8899-aabbccddeezz'] as $input) {
    $check(StaffStats::playerPath($input) === null, 'Unsafe player identifier accepted');
}
$linkedUuid = '00112233-4455-6677-8899-aabbccddeeff';
foreach (['social', 'connection'] as $resource) {
    $check(StaffStats::ownerPath($resource, strtoupper($linkedUuid)) === '/api/owner/' . $resource . '/' . $linkedUuid, 'Valid linked player rejected');
    foreach (['Jerred', '../raw', $linkedUuid . '?other=1', '------------------------------------', '00112233-4455-6677-aabbccddeeff'] as $input) {
        $rejected = false;
        try {
            StaffStats::fetchOwner($resource, $input);
        } catch (InvalidArgumentException $e) {
            $rejected = true;
        }
        $check($rejected, 'Invalid linked UUID accepted');
    }
}
foreach (['../staff', 'connection?uuid=other', 'network', ''] as $resource) {
    $check(StaffStats::ownerPath($resource, $linkedUuid) === null, 'Unapproved owner resource accepted');
}
foreach (['/api/owner/social/' . $linkedUuid, '/api/owner/connection/' . $linkedUuid, '/api/staff/players/x/raw', 'http://example.com/', '/api/staff/moderation?admin=1', '/api/staff/players/------------------------------------/moderation'] as $path) {
    $rejected = false;
    try {
        StaffStats::fetch($path);
    } catch (InvalidArgumentException $e) {
        $rejected = true;
    }
    $check($rejected, 'Unsafe upstream route accepted');
}
echo "Staff stats proxy route constraints passed.\n";
