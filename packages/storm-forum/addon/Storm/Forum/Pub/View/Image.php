<?php

declare(strict_types=1);

namespace Storm\Forum\Pub\View;

use Storm\Forum\Service\ErrorBoundary;
use Storm\Forum\Service\RequiredFile;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__, 2) . '/Service/ErrorBoundary.php';
}
if (!class_exists(RequiredFile::class)) {
    require_once dirname(__DIR__, 2) . '/Service/RequiredFile.php';
}

final class Image extends \XF\Mvc\View
{
    public function renderRaw(): string
    {
        return ErrorBoundary::run(__METHOD__, function (): string {
            $path = $this->params['path'] ?? null;
            if (!is_string($path)) {
                throw new \RuntimeException('The rendered image has no path');
            }
            return RequiredFile::contents($path);
        }, __FILE__, __LINE__);
    }
}
