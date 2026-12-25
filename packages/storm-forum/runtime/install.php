<?php

declare(strict_types=1);

// The installation password stays in process memory, never in argv or command output.
require '/app/forum/src/XF.php';
XF::start('/app/forum');
$app = XF::setupApp('XF\Install\App');
$app->start();
if ((new XF\Install\Helper($app))->isInstalled()) {
    $installed = $app->db()->fetchOne("SELECT version_id FROM xf_addon WHERE addon_id = 'XF'");
    if (!is_numeric($installed)) {
        throw new RuntimeException('Installed XenForo version is missing.');
    }
    if ((int) $installed > XF::$versionId) {
        throw new RuntimeException('The database is from a newer XenForo release; it cannot run this one.');
    }
    if ((int) $installed === XF::$versionId) {
        fwrite(STDOUT, "Existing installation; no install action taken.\n");
        exit(0);
    }
    // XenForo records each finished upgrade step, so a repeated run resumes.
    $name = 'xf:upgrade';
    $arguments = [];
} else {
    if ($app->db()->fetchOne('SHOW TABLES')) {
        throw new RuntimeException('Incomplete installation: inspect the failed release before resuming; existing tables will not be overwritten.');
    }
    $get = static function (string $key): string {
        $value = getenv($key);
        if ($value === false || $value === '') {
            throw new RuntimeException("Missing {$key}");
        }
        return $value;
    };
    $name = 'xf:install';
    $arguments = [
        '--user' => $get('ADMIN_USERNAME'), '--password' => $get('ADMIN_PASSWORD'),
        '--email' => $get('ADMIN_EMAIL'), '--title' => 'The Storm',
        '--url' => $get('FORUM_URL'),
    ];
}
$input = new Symfony\Component\Console\Input\ArrayInput([...$arguments, '--skip-statistics' => true]);
$input->setInteractive(false);
$console = require '/opt/storm-forum/runtime/console.php';
$command = $console->find($name);
$status = $command->run($input, new Symfony\Component\Console\Output\ConsoleOutput());
if ($status === 0) {
    stormConsoleCleanup();
}
exit($status);
