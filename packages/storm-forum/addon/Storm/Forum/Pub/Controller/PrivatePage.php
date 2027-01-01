<?php

declare(strict_types=1);

namespace Storm\Forum\Pub\Controller;

use Storm\Forum\Service\ErrorBoundary;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__, 2) . '/Service/ErrorBoundary.php';
}

/** A page about the signed-in member: it is never cached, and its address is not passed on. */
trait PrivatePage
{
    public function actionIndex(): \XF\Mvc\Reply\AbstractReply
    {
        return ErrorBoundary::run(self::class . '::actionIndex', function (): \XF\Mvc\Reply\AbstractReply {
            $this->app()->response()->setHeaders(['Cache-Control' => 'no-store', 'Referrer-Policy' => 'no-referrer']);
            return $this->reply();
        }, __FILE__, __LINE__);
    }

    abstract private function reply(): \XF\Mvc\Reply\AbstractReply;
}
