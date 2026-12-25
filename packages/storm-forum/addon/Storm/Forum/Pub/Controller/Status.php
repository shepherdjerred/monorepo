<?php

declare(strict_types=1);

namespace Storm\Forum\Pub\Controller;

use Storm\Forum\Service\ErrorBoundary;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__, 2) . '/Service/ErrorBoundary.php';
}

final class Status extends \XF\Pub\Controller\AbstractController
{
    public function actionIndex(): \XF\Mvc\Reply\View
    {
        return ErrorBoundary::run(__METHOD__, function (): \XF\Mvc\Reply\View {
            $status = \Storm\Forum\Service\MinecraftStatus::read();
            $html = $this->app()->templater()->renderTemplate('public:storm_minecraft_status', ['status' => $status]);
            $this->app()->response()->setHeaders(['Cache-Control' => 'no-store']);
            $reply = $this->view('Storm\Forum:Json', '', ['data' => ['status' => $status, 'html' => $html]]);
            $reply->setResponseType('json');
            return $reply;
        }, __FILE__, __LINE__);
    }
}
