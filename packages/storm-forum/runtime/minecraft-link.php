<?php

declare(strict_types=1);

header('Content-Type: application/json');
header('Cache-Control: no-store');

function minecraftLinkResponse(int $status, string $outcome): void
{
    http_response_code($status);
    echo json_encode(['outcome' => $outcome], JSON_THROW_ON_ERROR);
}

$expected = getenv('STORM_FORUM_MINECRAFT_LINK_TOKEN');
if (!is_string($expected) || strlen($expected) < 32) {
    minecraftLinkResponse(503, 'unavailable');
    return;
}
$authorization = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
if (!is_string($authorization) || !hash_equals('Bearer ' . $expected, $authorization)) {
    minecraftLinkResponse(401, 'unauthorized');
    return;
}
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    header('Allow: POST');
    minecraftLinkResponse(405, 'post_required');
    return;
}
if (file_exists('/var/lib/storm-forum/.maintenance') || file_exists('/var/lib/storm-forum/.release-lock')) {
    minecraftLinkResponse(503, 'unavailable');
    return;
}
$body = file_get_contents('php://input', false, null, 0, 2049);
if (!is_string($body) || strlen($body) > 2048) {
    minecraftLinkResponse(400, 'invalid_request');
    return;
}
try {
    $payload = json_decode($body, true, 8, JSON_THROW_ON_ERROR);
} catch (JsonException) {
    minecraftLinkResponse(400, 'invalid_request');
    return;
}
$code = $payload['code'] ?? null;
$uuid = $payload['uuid'] ?? null;
$name = $payload['name'] ?? null;
if (!is_string($code) || !preg_match('/^[a-f0-9]{32}$/iD', $code)
    || !is_string($uuid) || !preg_match('/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iD', $uuid)
    || !is_string($name) || !preg_match('/^[.a-z0-9_ -]{1,64}$/iD', $name) || trim($name) === '') {
    minecraftLinkResponse(400, 'invalid_request');
    return;
}
require '/app/forum/src/XF.php';
XF::start('/app/forum');
$app = XF::setupApp('XF\Cli\App');
$app->start();
$links = $app->service('Storm\Forum:MinecraftLinks');
if ($links->redeem($code, $uuid, $name)) {
    minecraftLinkResponse(200, 'linked');
} else {
    minecraftLinkResponse(409, 'code_unavailable');
}
