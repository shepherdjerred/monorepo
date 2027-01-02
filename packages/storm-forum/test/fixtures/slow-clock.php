<?php

declare(strict_types=1);

// A clock for the add-on's services on which everything takes two seconds.

namespace Storm\Forum\Service;

function hrtime(bool $asNumber): int
{
    static $now = 0;
    $now += $asNumber ? 2_000_000_000 : 0;
    return $now;
}
