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

final class Member extends XFCP_Member
{
    public function actionIndex(\XF\Mvc\ParameterBag $params)
    {
        $redirect = ErrorBoundary::run(__METHOD__, function () use ($params) {
            $users = $this->app()->registry()->get('stormForumHistoricalUsers') ?: [];
            foreach ($users as $identity) {
                if (in_array((int) $params->user_id, $identity['retiredUserIds'] ?? [], true)
                    && preg_match('#^members/([^/]+)\.' . (int) $params->user_id . '(?:/|$)#', $this->request->getRoutePath(), $match)
                    && in_array($match[1], $identity['slugs'], true)) {
                    $user = $this->assertViewableUser(HistoryRecords::id($identity['userId']) ?? 0);
                    return $this->redirectPermanently($this->buildLink('members', $user));
                }
            }
            $old = $users[$params->user_id] ?? null;
            if ($old && $old['userId'] !== (int) $params->user_id
                && preg_match('#^members/([^/]+)\.' . (int) $params->user_id . '(?:/|$)#', $this->request->getRoutePath(), $match)
                && in_array($match[1], $old['slugs'], true)) {
                $user = $this->assertViewableUser(HistoryRecords::id($old['userId']) ?? 0);
                return $this->redirectPermanently($this->buildLink('members', $user));
            }
            return null;
        }, __FILE__, __LINE__);
        if ($redirect !== null) {
            return $redirect;
        }
        return parent::actionIndex($params);
    }
}
