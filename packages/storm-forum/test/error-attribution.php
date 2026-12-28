<?php

declare(strict_types=1);

namespace {
    require_once '/opt/storm-forum/addon/Storm/Forum/Service/ErrorBoundary.php';
    require_once '/opt/storm-forum/runtime/reportable-errors-lib.php';
    require_once __DIR__ . '/fixtures/error-attribution-stubs.php';
}

namespace {
    use Storm\Forum\Mail\RequiredStartTlsTransport;
    use Storm\Forum\Pub\Controller\Thread;
    use Storm\Forum\Service\ErrorBoundary;

    require_once '/opt/storm-forum/addon/Storm/Forum/Mail/RequiredStartTlsTransport.php';
    require_once '/opt/storm-forum/addon/Storm/Forum/Pub/Controller/Thread.php';

    $check = static function (bool $condition, string $message): void {
        if (!$condition) {
            throw new \RuntimeException($message);
        }
    };

    $spoolPath = tempnam('/tmp', 'storm-error-spool-');
    $externalHelper = tempnam('/tmp', 'storm-external-');
    if ($spoolPath === false || $externalHelper === false) {
        throw new \RuntimeException('Failed to create temp files');
    }
    unlink($spoolPath);
    file_put_contents(
        $externalHelper,
        "<?php\nfunction stormTestExternalThrow(string \$secretArg): void { throw new \\RuntimeException('External failure for player Alex' . (\$secretArg === '' ? '?' : '')); }\n",
    );
    require_once $externalHelper;

    try {
        ErrorBoundary::resetForTesting();
        ErrorBoundary::setSpoolPathForTesting($spoolPath);

        // 1. Expected control-flow exceptions are rethrown without recording.
        foreach ([
            new \XF\Mvc\Reply\Exception('Not found'),
            new \XF\PrintableException('User validation failed'),
            new \Storm\Forum\Cli\Command\InvalidAnnouncement('Bad announcement'),
        ] as $expectedControlFlow) {
            $caught = null;
            try {
                ErrorBoundary::run('Storm\\Forum\\Pub\\Controller\\Portal::actionIndex', static function () use ($expectedControlFlow): void {
                    throw $expectedControlFlow;
                }, __FILE__, __LINE__, 1700000000);
            } catch (\Throwable $e) {
                $caught = $e;
            }
            $check($caught === $expectedControlFlow, 'Expected control-flow exception was not rethrown unchanged');
        }
        $check(!is_file($spoolPath), 'Expected control-flow exceptions must not create spool entries');

        // 2. Direct failure + external wrapping preserves original Throwable and keeps every message without its credentials.
        $secretToken = 'SUPER_SECRET_USER_DATA_12345';
        $inner = new \RuntimeException('Database failed for player Steve with password=' . $secretToken);
        $wrapped = new \LogicException('External wrapper: token=' . $secretToken, 0, $inner);
        $attribution = ErrorBoundary::attribute(
            $wrapped,
            'Storm\\Forum\\Listener::appSetup',
            '/app/forum/src/addons/Storm/Forum/Listener.php',
            40,
            1700000010,
        );
        $check($attribution !== null, 'Expected attribution for wrapped exception');
        $check($attribution['entrypoint'] === 'Storm\\Forum\\Listener::appSetup', 'Entrypoint mismatch');
        $check($attribution['exception_class'] === 'LogicException', 'Exception class mismatch');
        $check(!str_contains(json_encode($attribution, JSON_THROW_ON_ERROR), $secretToken), 'Attribution leaked a credential from a message');

        // 3. External dependency failure called from an addon frame attributes to trace or fallback without leaking args.
        $caughtExternal = null;
        try {
            ErrorBoundary::run(
                'Storm\\Forum\\Pub\\Controller\\Portal::actionIndex',
                static function () use ($secretToken): void {
                    stormTestExternalThrow($secretToken);
                },
                '/app/forum/src/addons/Storm/Forum/Pub/Controller/Portal.php',
                28,
                1700000020,
            );
        } catch (\Throwable $e) {
            $caughtExternal = $e;
        }
        $check($caughtExternal instanceof \RuntimeException, 'External exception was not rethrown');
        $records = stormForumReadSpool($spoolPath);
        $check(count($records) === 1, 'Expected 1 spool record for external call inside boundary');
        $check($records[0]['filename'] === 'src/addons/Storm/Forum/Pub/Controller/Portal.php', 'Fallback/trace filename mismatch');
        $check($records[0]['line'] === 28, 'Fallback line mismatch');
        $check($records[0]['origin'] === 'entrypoint', 'Expected entrypoint origin when helper is outside Storm/Forum');
        $rawSpool = file_get_contents($spoolPath);
        $check(is_string($rawSpool) && !str_contains($rawSpool, $secretToken), 'Spool leaked a call argument');
        $check(is_string($rawSpool) && str_contains($rawSpool, 'External failure for player Alex'), 'The spool must keep the exception message');

        // 4. Nested boundaries record only once via WeakMap deduplication.
        $nestedCaught = null;
        try {
            ErrorBoundary::run(
                'Storm\\Forum\\Pub\\Controller\\Misc::actionStyle',
                static function (): void {
                    ErrorBoundary::run(
                        'Storm\\Forum\\Service\\Preferences::publish',
                        static function (): void {
                            throw new \RuntimeException('Nested boom');
                        },
                        '/app/forum/src/addons/Storm/Forum/Service/Preferences.php',
                        40,
                        1700000030,
                    );
                },
                '/app/forum/src/addons/Storm/Forum/Pub/Controller/Misc.php',
                30,
                1700000030,
            );
        } catch (\Throwable $e) {
            $nestedCaught = $e;
        }
        $check($nestedCaught instanceof \RuntimeException, 'Nested exception not rethrown');
        $records = stormForumReadSpool($spoolPath);
        $check(count($records) === 2, 'Nested boundaries double-recorded the same exception');
        $check($records[1]['entrypoint'] === 'Storm\\Forum\\Service\\Preferences::publish', 'Inner boundary should own attribution');

        // 5. Real entrypoint: RequiredStartTlsTransport throws when AUTH runs before STARTTLS.
        $transport = new RequiredStartTlsTransport();
        $transportFailure = null;
        try {
            $transport->executeCommand('AUTH PLAIN dGVzdA==', [235]);
        } catch (\Throwable $e) {
            $transportFailure = $e;
        }
        $check($transportFailure instanceof \Symfony\Component\Mailer\Exception\TransportException, 'TransportException was not rethrown');
        $records = stormForumReadSpool($spoolPath);
        $check(count($records) === 3, 'RequiredStartTlsTransport failure was not recorded');
        $check($records[2]['filename'] === 'src/addons/Storm/Forum/Mail/RequiredStartTlsTransport.php', 'Mail transport filename mismatch');
        $check($records[2]['origin'] === 'addon', 'Mail transport origin should be addon');
        $check(!str_contains((string) file_get_contents($spoolPath), 'dGVzdA=='), 'Spool leaked SMTP command payload');

        // 5b. External exception thrown inside parent::doHeloCommand() attributes via trace to RequiredStartTlsTransport.php.
        \Symfony\Component\Mailer\Transport\Smtp\EsmtpTransport::$throwInHelo = true;
        $heloFailure = null;
        try {
            $transport->triggerHelo();
        } catch (\Throwable $e) {
            $heloFailure = $e;
        } finally {
            \Symfony\Component\Mailer\Transport\Smtp\EsmtpTransport::$throwInHelo = false;
        }
        $check($heloFailure instanceof \Symfony\Component\Mailer\Exception\TransportException, 'HELO exception was not rethrown');
        $records = stormForumReadSpool($spoolPath);
        $check(count($records) === 4, 'External HELO failure inside RequiredStartTlsTransport was not recorded');
        $check($records[3]['filename'] === 'src/addons/Storm/Forum/Mail/RequiredStartTlsTransport.php', 'Trace filename mismatch');
        $check($records[3]['origin'] === 'trace', 'Expected trace origin when external parent method throws');
        $check(!str_contains((string) file_get_contents($spoolPath), 'pw123'), 'Spool leaked a credential from a vendor message');
        $check(str_contains((string) file_get_contents($spoolPath), 'External SMTP EHLO failure with secret=[REDACTED]'), 'A vendor message must be kept without its credential');

        // 6. Unrelated XF core failures in parent::actionIndex() must not trigger Storm attribution.
        $threadController = new Thread();
        $parentCoreFailure = null;
        try {
            $threadController->actionIndex(new \XF\Mvc\ParameterBag());
        } catch (\Throwable $e) {
            $parentCoreFailure = $e;
        }
        $check($parentCoreFailure instanceof \RuntimeException, 'Parent core exception not rethrown');
        $check(count(stormForumReadSpool($spoolPath)) === 4, 'Unrelated parent::actionIndex() failure created a false-positive spool entry');

        // 7. Deduplication and wrapped-vs-direct batching in reportable-errors-lib.php.
        unlink($spoolPath);
        ErrorBoundary::resetForTesting();
        ErrorBoundary::setSpoolPathForTesting($spoolPath);

        // Create 3 boundary records:
        // [0] at t=1000: Portal.php:28 (will match direct xf_error_log row -> deduplicated)
        // [1] at t=1001: RequiredStartTlsTransport.php:22 (wrapped in xf_error_log as src/XF/Mail/Mailer.php -> MUST be emitted!)
        // [2] at t=1001: Portal.php:28 (same filename/line as direct row, 1s later, NO second xf_error_log row -> MUST be emitted!)
        ErrorBoundary::record(
            'Storm\\Forum\\Pub\\Controller\\Portal::actionIndex',
            new \RuntimeException('direct'),
            '/app/forum/src/addons/Storm/Forum/Pub/Controller/Portal.php',
            28,
            1000,
        );
        ErrorBoundary::record(
            'Storm\\Forum\\Mail\\RequiredStartTlsTransport::executeCommand',
            new \Symfony\Component\Mailer\Exception\TransportException('wrapped'),
            '/app/forum/src/addons/Storm/Forum/Mail/RequiredStartTlsTransport.php',
            22,
            1001,
        );
        ErrorBoundary::record(
            'Storm\\Forum\\Pub\\Controller\\Portal::actionIndex',
            new \RuntimeException('second wrapped'),
            '/app/forum/src/addons/Storm/Forum/Pub/Controller/Portal.php',
            28,
            1001,
        );
        // Also an unsettled entry at t=1009 (when now=1010, settle=2 -> deferred!).
        ErrorBoundary::record(
            'Storm\\Forum\\Listener::publicPage',
            new \RuntimeException('unsettled'),
            '/app/forum/src/addons/Storm/Forum/Listener.php',
            18,
            1009,
        );

        $spoolRecords = stormForumReadSpool($spoolPath);
        $check(count($spoolRecords) === 4, 'Expected 4 spool records');

        $xfRows = [
            [
                'error_id' => 1,
                'exception_date' => 999,
                'filename' => 'src/XF/Pub/Controller/Forum.php',
                'line' => 55,
            ],
            [
                'error_id' => 2,
                'exception_date' => 1000,
                'filename' => 'src/addons/Storm/Forum/Pub/Controller/Portal.php',
                'line' => 28,
                'exception_type' => 'TypeError',
                'message' => 'Unknown portal for player Steve, api_key=SUPER_SECRET_USER_DATA_12345',
                'trace_string' => "#0 src/XF/Mvc/Dispatcher.php(362): Storm\\Forum\\Pub\\Controller\\Portal->actionIndex('SUPER_SECRET_US...')\n#1 [internal function]: XF\\Mvc\\Dispatcher->dispatchClass()\n#2 {main}",
            ],
            [
                'error_id' => 3,
                'exception_date' => 1001,
                'filename' => 'src/XF/Mail/Mailer.php',
                'line' => 140,
            ],
        ];

        $mockDb = new class ($xfRows) {
            /** @param list<array{error_id:int,exception_date:int,filename:string,line:int,exception_type?:string,message?:string,trace_string?:string}> $rows */
            public function __construct(private array $rows) {}
            private function anchor(array $row): string
            {
                return hash('sha256', "{$row['error_id']}:{$row['exception_date']}:{$row['filename']}:{$row['line']}");
            }
            public function fetchRow(string $sql, array $params = []): array|false
            {
                $sorted = $this->rows;
                usort($sorted, static fn($a, $b) => $b['error_id'] <=> $a['error_id']);
                if ($sorted === []) {
                    return false;
                }
                $top = $sorted[0];
                return ['error_id' => $top['error_id'], 'anchor' => $this->anchor($top)];
            }
            public function fetchOne(string $sql, array $params = []): mixed
            {
                if (str_contains($sql, 'COALESCE(MAX(error_id), 0)')) {
                    return $this->rows === [] ? 0 : max(array_column($this->rows, 'error_id'));
                }
                $id = (int) $params[0];
                foreach ($this->rows as $row) {
                    if ($row['error_id'] === $id) {
                        return $this->anchor($row);
                    }
                }
                return false;
            }
            public function fetchAll(string $sql, array $params = []): array
            {
                if (str_contains($sql, 'filename LIKE ?')) {
                    $after = (int) $params[0];
                    $prefix = rtrim((string) $params[1], '%');
                    $out = [];
                    foreach ($this->rows as $row) {
                        if ($row['error_id'] > $after && str_starts_with($row['filename'], $prefix)) {
                            $out[] = $row + ['anchor' => $this->anchor($row)];
                        }
                    }
                    return array_slice($out, 0, 10);
                }
                if (str_contains($sql, 'filename = ? AND line = ?')) {
                    [$filename, $line, $minAt, $maxAt] = $params;
                    $out = [];
                    foreach ($this->rows as $row) {
                        if ($row['filename'] === $filename
                            && $row['line'] === (int) $line
                            && $row['exception_date'] >= (int) $minAt
                            && $row['exception_date'] <= (int) $maxAt) {
                            $out[] = ['error_id' => $row['error_id'], 'exception_date' => $row['exception_date']];
                        }
                    }
                    return $out;
                }
                throw new \RuntimeException('Unexpected query: ' . $sql);
            }
        };

        $batch = stormForumReportableErrorsBatch($mockDb, 0, null, null, $spoolPath, 1010, 2);
        $check($batch['latest'] === 3, 'Latest error_id mismatch');
        $check(count($batch['errors']) === 3, 'Expected 1 xf_error_log row + 2 non-deduplicated boundary rows');
        $check($batch['errors'][0]['source'] === 'xf_error_log' && $batch['errors'][0]['error_id'] === 2, 'First entry should be direct xf_error_log row 2');
        $reported = json_encode($batch['errors'], JSON_THROW_ON_ERROR);
        $check(str_contains($reported, 'Unknown portal for player Steve, api_key=[REDACTED]') && str_contains($reported, '"wrapped"'), 'Reported errors must keep their messages');
        $check(!str_contains($reported, 'SUPER_SECRET'), 'Reported errors leaked a credential or a call argument');
        $check($batch['errors'][1]['source'] === 'addon_boundary' && $batch['errors'][1]['boundary_id'] === $spoolRecords[1]['id'], 'Second entry should be wrapped mail transport boundary row');
        $check($batch['errors'][2]['source'] === 'addon_boundary' && $batch['errors'][2]['boundary_id'] === $spoolRecords[2]['id'], 'Third entry should be second non-deduplicated Portal boundary row');
        $check($batch['boundary_latest'] === $spoolRecords[2]['id'], 'Boundary latest must stop before unsettled record');

        // Re-run at t=1012: unsettled Listener record is now settled and emitted; prior 3 are not re-emitted.
        $nextBatch = stormForumReportableErrorsBatch(
            $mockDb,
            $batch['latest'],
            $batch['boundary_latest'],
            $batch['boundary_anchor'],
            $spoolPath,
            1012,
            2,
        );
        $check(count($nextBatch['errors']) === 1, 'Expected only newly settled Listener boundary error');
        $check($nextBatch['errors'][0]['boundary_id'] === $spoolRecords[3]['id'], 'Expected Listener boundary id');
        $check($nextBatch['boundary_latest'] === $spoolRecords[3]['id'], 'Boundary latest did not advance');

        // 8. Spool compaction retains cursor anchor and recent dedup window while dropping old records.
        unlink($spoolPath);
        for ($n = 0; $n < 210; $n++) {
            ErrorBoundary::record(
                'Storm\\Forum\\Listener::publicPage',
                new \RuntimeException('compact'),
                '/app/forum/src/addons/Storm/Forum/Listener.php',
                15,
                1000 + $n,
            );
        }
        $all = stormForumReadSpool($spoolPath);
        $check(count($all) === 210, 'Expected 210 records before compaction');
        $keep = $all[205];
        stormForumCompactSpool($spoolPath, $keep['id'], stormForumBoundaryAnchor($keep), 200, 10);
        $compacted = stormForumReadSpool($spoolPath);
        $check(count($compacted) < 210, 'Spool compaction did not trim old records');
        $check(in_array($keep['id'], array_column($compacted, 'id'), true), 'Spool compaction dropped the cursor anchor record');

        // 8b. Spool compaction retains the deduplication window relative to the acknowledged cursor even when backlog extends far ahead.
        unlink($spoolPath);
        for ($n = 0; $n < 204; $n++) {
            ErrorBoundary::record(
                'Storm\\Forum\\Listener::publicPage',
                new \RuntimeException('old'),
                '/app/forum/src/addons/Storm/Forum/Listener.php',
                15,
                1000 + $n,
            );
        }
        // Record 204 (t=1204): acknowledged direct Portal failure.
        ErrorBoundary::record(
            'Storm\\Forum\\Pub\\Controller\\Portal::actionIndex',
            new \RuntimeException('direct'),
            '/app/forum/src/addons/Storm/Forum/Pub/Controller/Portal.php',
            28,
            1204,
        );
        // Record 205 (t=1205): acknowledged cursor on another entrypoint.
        ErrorBoundary::record(
            'Storm\\Forum\\Listener::publicPage',
            new \RuntimeException('cursor'),
            '/app/forum/src/addons/Storm/Forum/Listener.php',
            15,
            1205,
        );
        // Record 206 (t=1206): pending wrapped Portal failure at the same line.
        ErrorBoundary::record(
            'Storm\\Forum\\Pub\\Controller\\Portal::actionIndex',
            new \RuntimeException('wrapped'),
            '/app/forum/src/addons/Storm/Forum/Pub/Controller/Portal.php',
            28,
            1206,
        );
        // Record 207 (t=2000): newer backlog far ahead of the cursor.
        ErrorBoundary::record(
            'Storm\\Forum\\Listener::publicPage',
            new \RuntimeException('backlog'),
            '/app/forum/src/addons/Storm/Forum/Listener.php',
            15,
            2000,
        );
        $backlogRecords = stormForumReadSpool($spoolPath);
        $cursorRec = $backlogRecords[205];
        $backlogDb = new class {
            public function fetchOne(string $sql, array $params = []): mixed
            {
                if (str_contains($sql, 'MAX(error_id)')) {
                    return 2;
                }
                return hash('sha256', '2:1204:src/addons/Storm/Forum/Pub/Controller/Portal.php:28');
            }
            public function fetchAll(string $sql, array $params = []): array
            {
                if (str_contains($sql, 'filename LIKE ?')) {
                    return [];
                }
                return $params[0] === 'src/addons/Storm/Forum/Pub/Controller/Portal.php'
                    ? [['error_id' => 2, 'exception_date' => 1204]]
                    : [];
            }
        };
        $backlogBatch = stormForumReportableErrorsBatch(
            $backlogDb,
            2,
            $cursorRec['id'],
            stormForumBoundaryAnchor($cursorRec),
            $spoolPath,
            2010,
            2,
        );
        $check(count($backlogBatch['errors']) === 2, 'Compaction dropped pre-cursor deduplication history and swallowed pending wrapped error');
        $check($backlogBatch['errors'][0]['boundary_id'] === $backlogRecords[206]['id'], 'Expected pending wrapped Portal error at t=1206');

        // 9. Records written before exceptions were kept are still read, and corrupt spool lines fail loudly.
        $older = [
            'schema' => 1,
            'id' => str_repeat('a', 32),
            'occurred_at' => 3000,
            'filename' => 'src/addons/Storm/Forum/Listener.php',
            'line' => 15,
            'entrypoint' => 'Storm\\Forum\\Listener::publicPage',
            'origin' => 'entrypoint',
            'exception_class' => 'RuntimeException',
        ];
        file_put_contents($spoolPath, json_encode($older, JSON_THROW_ON_ERROR) . "\n");
        $check(stormForumReadSpool($spoolPath) === [['schema' => 2] + $older + ['exceptions' => []]], 'A record without exceptions was not read');
        file_put_contents($spoolPath, "{\"bad\":true}\n", FILE_APPEND);
        $failedOnCorrupt = false;
        try {
            stormForumReadSpool($spoolPath);
        } catch (\RuntimeException) {
            $failedOnCorrupt = true;
        }
        $check($failedOnCorrupt, 'Corrupt spool line was not rejected');

        // 10. A file read that fails is attributed to the line that asked for the file.
        require_once dirname(__DIR__) . '/addon/Storm/Forum/Service/MinecraftStatus.php';
        $reader = '/opt/storm-forum/addon/Storm/Forum/Service/MinecraftStatus.php';
        $source = file($reader);
        $calls = $source === false ? [] : array_keys(array_filter($source, static fn(string $text): bool => str_contains($text, 'RequiredFile::json($path, true)')));
        $check(count($calls) === 1, 'Expected one read of the Minecraft cache to attribute to');
        $callLine = ($calls[0] ?? 0) + 1;
        $cache = tempnam('/tmp', 'storm-cache-');
        if ($cache === false) {
            throw new \RuntimeException('Failed to create a cache fixture');
        }
        foreach (['unreadable' => ['{}', 0000, 'Cannot read '], 'malformed' => ['{"state":', 0600, 'Malformed JSON in ']] as $state => [$contents, $mode, $message]) {
            unlink($spoolPath);
            ErrorBoundary::resetForTesting();
            ErrorBoundary::setSpoolPathForTesting($spoolPath);
            chmod($cache, 0600);
            file_put_contents($cache, $contents);
            chmod($cache, $mode);
            $failure = '';
            try {
                ErrorBoundary::run(
                    'Storm\\Forum\\Pub\\Controller\\Status::actionIndex',
                    static fn(): array => \Storm\Forum\Service\MinecraftStatus::read($cache),
                    '/app/forum/src/addons/Storm/Forum/Pub/Controller/Status.php',
                    1,
                );
            } catch (\RuntimeException $e) {
                $failure = $e->getMessage();
            }
            $check(str_starts_with($failure, $message . $cache), "The {$state} cache did not fail by name: {$failure}");
            $records = stormForumReadSpool($spoolPath);
            $check(count($records) === 1, "Expected one record for the {$state} cache");
            $record = $records[0] ?? throw new \RuntimeException("No record for the {$state} cache");
            $actual = "{$record['filename']}:{$record['line']} ({$record['origin']})";
            $expected = "src/addons/Storm/Forum/Service/MinecraftStatus.php:{$callLine} (trace)";
            $check($actual === $expected, "The {$state} cache was attributed to {$actual}, not {$expected}");
        }
        chmod($cache, 0600);
        unlink($cache);

        echo "Storm Forum ErrorBoundary attribution, deduplication, privacy, and spool compaction tests passed.\n";
    } finally {
        ErrorBoundary::resetForTesting();
        @unlink($spoolPath);
        @unlink($externalHelper);
    }
}
