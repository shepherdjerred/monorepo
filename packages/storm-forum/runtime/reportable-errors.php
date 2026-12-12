<?php
require '/app/forum/src/XF.php';
XF::start('/app/forum');
set_exception_handler(static function (Throwable $error): void {
    // Native exception text can contain credentials and user data.
    fwrite(STDERR, "Forum error import query failed\n");
    exit(1);
});
$app = XF::setupApp('XF\Cli\App');
$app->start();
$db = $app->db();
$anchorSql = "SHA2(CONCAT(error_id, ':', exception_date, ':', filename, ':', line), 256)";
if (($argv[1] ?? '') === '--latest' && count($argv) === 2) {
    $latest = $db->fetchRow("SELECT error_id, $anchorSql AS anchor FROM xf_error_log ORDER BY error_id DESC LIMIT 1");
    echo json_encode(['latest' => (int)($latest['error_id'] ?? 0), 'anchor' => $latest['anchor'] ?? null], JSON_THROW_ON_ERROR), "\n";
    exit(0);
}
if (($argv[1] ?? '') !== '--after' || count($argv) !== 3 || !preg_match('/^(0|[1-9][0-9]*)$/D', $argv[2])) {
    throw new InvalidArgumentException('Invalid error cursor');
}
// Never select message, trace_string, request_state, user_id or ip_address.
$rows = $db->fetchAll(
    "SELECT error_id, exception_date, filename, line, $anchorSql AS anchor FROM xf_error_log WHERE error_id > ? AND filename LIKE ? ORDER BY error_id ASC LIMIT 10",
    [(int)$argv[2], 'src/addons/Storm/Forum/%']
);
echo json_encode([
    'latest' => (int)$db->fetchOne('SELECT COALESCE(MAX(error_id), 0) FROM xf_error_log'),
    'anchor' => $db->fetchOne("SELECT $anchorSql FROM xf_error_log WHERE error_id = ?", [(int)$argv[2]]) ?: null,
    'errors' => $rows,
], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES), "\n";
