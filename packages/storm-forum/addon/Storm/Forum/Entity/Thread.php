<?php

declare(strict_types=1);

namespace Storm\Forum\Entity;

use Storm\Forum\Service\ErrorBoundary;
use XF\Mvc\Entity\Structure;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__) . '/Service/ErrorBoundary.php';
}

class Thread extends XFCP_Thread
{
    public function getStormHistoricalPoll(): array
    {
        return ErrorBoundary::run(
            __METHOD__,
            fn(): array => ($this->app()->registry()->get('stormHistoryPolls') ?: [])[$this->thread_id] ?? [],
            __FILE__,
            __LINE__,
        );
    }

    public static function getStructure(Structure $structure)
    {
        $structure = parent::getStructure($structure);
        return ErrorBoundary::run(__METHOD__, static function () use ($structure): Structure {
            $structure->getters['storm_historical_poll'] = ['getter' => 'getStormHistoricalPoll', 'cache' => true];
            return $structure;
        }, __FILE__, __LINE__);
    }
}
