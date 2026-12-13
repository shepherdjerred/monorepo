<?php
namespace Storm\Forum\Entity;

use XF\Mvc\Entity\Structure;

class User extends XFCP_User
{
    public function getStormHistorical(): bool
    {
        foreach ($this->app()->registry()->get('stormForumHistoricalUsers') ?: [] as $identity) {
            if ($identity['userId'] === $this->user_id) { return true; }
        }
        return false;
    }

    public static function getStructure(Structure $structure)
    {
        $structure = parent::getStructure($structure);
        $structure->getters['storm_historical'] = ['getter'=>'getStormHistorical', 'cache'=>true];
        $structure->getters['storm_archived'] = ['getter'=>'getStormArchived', 'cache'=>true];
        $structure->getters['storm_minecraft_player'] = ['getter'=>'getStormMinecraftPlayer', 'cache'=>true];
        return $structure;
    }

    public function getStormMinecraftPlayer(): ?array
    {
        return $this->user_id
            ? $this->app()->service('Storm\Forum:MinecraftLinks')->linkedPlayer((int)$this->user_id)
            : null;
    }

    protected function _postDelete()
    {
        parent::_postDelete();
        $this->app()->service('Storm\\Forum:MinecraftLinks')->forget((int)$this->user_id);
    }

    public function getStormArchived(): bool
    {
        foreach ($this->app()->registry()->get('stormForumHistoricalUsers') ?: [] as $identity) {
            if ($identity['userId'] === $this->user_id && empty($identity['claimed'])) { return true; }
        }
        return false;
    }
}
