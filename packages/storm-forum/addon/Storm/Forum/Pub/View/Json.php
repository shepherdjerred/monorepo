<?php

declare(strict_types=1);

namespace Storm\Forum\Pub\View;

use Storm\Forum\Service\ErrorBoundary;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__, 2) . '/Service/ErrorBoundary.php';
}

final class Json extends \XF\Mvc\View
{
    public function renderJson(): array
    {
        return ErrorBoundary::run(__METHOD__, fn(): array => $this->params['data'], __FILE__, __LINE__);
    }
}
