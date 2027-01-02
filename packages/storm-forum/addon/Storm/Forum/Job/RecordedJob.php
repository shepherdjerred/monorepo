<?php

declare(strict_types=1);

namespace Storm\Forum\Job;

use Storm\Forum\Service\ErrorBoundary;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__) . '/Service/ErrorBoundary.php';
}

/** A job that only the forum starts or stops, whose failures reach the error importer. */
trait RecordedJob
{
    abstract private function work(): \XF\Job\JobResult;

    /** @param float $maxRunTime */
    public function run($maxRunTime): \XF\Job\JobResult
    {
        return ErrorBoundary::run(self::class . '::run', $this->work(...), __FILE__, __LINE__);
    }

    public function canCancel(): bool
    {
        return false;
    }

    public function canTriggerByChoice(): bool
    {
        return false;
    }
}
