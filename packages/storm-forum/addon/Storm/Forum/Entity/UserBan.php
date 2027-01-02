<?php

declare(strict_types=1);

namespace Storm\Forum\Entity;

use Storm\Forum\Service\ErrorBoundary;
use Storm\Forum\Service\SessionsEnded;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__) . '/Service/ErrorBoundary.php';
}

class UserBan extends XFCP_UserBan
{
    protected function _postSave()
    {
        parent::_postSave();
        ErrorBoundary::run(__METHOD__, function (): void {
            if (!$this->isUpdate()) {
                SessionsEnded::queue($this->user_id, SessionsEnded::BANNED);
            }
        }, __FILE__, __LINE__);
    }
}
