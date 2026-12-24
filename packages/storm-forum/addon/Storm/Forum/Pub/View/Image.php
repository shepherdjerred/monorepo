<?php

namespace Storm\Forum\Pub\View;

use Storm\Forum\Service\ErrorBoundary;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__, 2) . '/Service/ErrorBoundary.php';
}

final class Image extends \XF\Mvc\View
{
    public function renderRaw(): string
    {
        return ErrorBoundary::run(__METHOD__, function (): string {
            $contents = file_get_contents($this->params['path']);
            if ($contents === false) {
                throw new \RuntimeException('Failed to read rendered image');
            }
            return $contents;
        }, __FILE__, __LINE__);
    }
}
