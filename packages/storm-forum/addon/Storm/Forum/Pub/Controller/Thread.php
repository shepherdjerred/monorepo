<?php

declare(strict_types=1);

namespace Storm\Forum\Pub\Controller;

use Storm\Forum\Service\ErrorBoundary;
use Storm\Forum\Service\HistoryRecords;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__, 2) . '/Service/ErrorBoundary.php';
}
if (!class_exists(HistoryRecords::class)) {
    require_once dirname(__DIR__, 2) . '/Service/HistoryRecords.php';
}

final class Thread extends XFCP_Thread
{
    public function actionIndex(\XF\Mvc\ParameterBag $params)
    {
        $redirect = ErrorBoundary::run(__METHOD__, function () use ($params) {
            $map = $this->app()->registry()->get('stormForumHistory') ?: [];
            $old = $map[$params->thread_id] ?? null;
            // Match the archived slug too: an unrelated native ID must retain its own route.
            if ($old && $old['threadId'] !== (int) $params->thread_id && preg_match('#^threads/([^/]+)\.' . (int) $params->thread_id . '(?:/|$)#', $this->request->getRoutePath(), $match)
                && $match[1] === $old['slug']) {
                $thread = $this->assertViewableThread(HistoryRecords::id($old['threadId']) ?? 0);
                return $this->redirectPermanently($this->buildLink('threads', $thread, ['page' => $params->page]));
            }
            return null;
        }, __FILE__, __LINE__);
        if ($redirect !== null) {
            return $redirect;
        }
        return parent::actionIndex($params);
    }
}
