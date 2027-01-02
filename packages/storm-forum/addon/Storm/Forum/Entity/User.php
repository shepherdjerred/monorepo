<?php

declare(strict_types=1);

namespace Storm\Forum\Entity;

use Storm\Forum\Service\ErrorBoundary;
use Storm\Forum\Service\SessionsEnded;
use XF\Mvc\Entity\Structure;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__) . '/Service/ErrorBoundary.php';
}

class User extends XFCP_User
{
    public function getStormHistorical(): bool
    {
        return ErrorBoundary::run(__METHOD__, function (): bool {
            foreach ($this->app()->registry()->get('stormForumHistoricalUsers') ?: [] as $identity) {
                if ($identity['userId'] === $this->user_id) {
                    return true;
                }
            }
            return false;
        }, __FILE__, __LINE__);
    }

    public static function getStructure(Structure $structure)
    {
        $structure = parent::getStructure($structure);
        return ErrorBoundary::run(__METHOD__, static function () use ($structure): Structure {
            $structure->getters['storm_historical'] = ['getter' => 'getStormHistorical', 'cache' => true];
            $structure->getters['storm_archived'] = ['getter' => 'getStormArchived', 'cache' => true];
            $structure->getters['storm_minecraft_player'] = ['getter' => 'getStormMinecraftPlayer', 'cache' => true];
            return $structure;
        }, __FILE__, __LINE__);
    }

    public function getStormMinecraftPlayer(): ?array
    {
        return ErrorBoundary::run(
            __METHOD__,
            fn(): ?array => $this->user_id
                ? $this->app()->service('Storm\Forum:MinecraftLinks')->linkedPlayer((int) $this->user_id)
                : null,
            __FILE__,
            __LINE__,
        );
    }

    protected function _postSave()
    {
        parent::_postSave();
        ErrorBoundary::run(__METHOD__, function (): void {
            $shut = ($this->isChanged(['user_state']) && in_array($this->user_state, ['disabled', 'rejected'], true))
                || ($this->isChanged(['security_lock']) && $this->security_lock !== '');
            if ($shut && $this->isUpdate()) {
                SessionsEnded::queue($this->user_id, SessionsEnded::DISABLED);
            }
        }, __FILE__, __LINE__);
    }

    /** A merge deletes the member it merges, so it ends up here too. */
    protected function _postDelete()
    {
        parent::_postDelete();
        ErrorBoundary::run(__METHOD__, function (): void {
            $this->app()->service('Storm\\Forum:MinecraftLinks')->forget((int) $this->user_id);
            SessionsEnded::queue($this->user_id, SessionsEnded::DELETED);
        }, __FILE__, __LINE__);
    }

    public function getStormArchived(): bool
    {
        return ErrorBoundary::run(__METHOD__, function (): bool {
            foreach ($this->app()->registry()->get('stormForumHistoricalUsers') ?: [] as $identity) {
                if ($identity['userId'] === $this->user_id && ($identity['claimed'] ?? false) !== true) {
                    return true;
                }
            }
            return false;
        }, __FILE__, __LINE__);
    }
}
