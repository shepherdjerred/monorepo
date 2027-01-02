<?php

declare(strict_types=1);

namespace Storm\Forum\Entity;

use Storm\Forum\Service\AccountSession;
use Storm\Forum\Service\ErrorBoundary;
use Storm\Forum\Service\SessionsEnded;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__) . '/Service/ErrorBoundary.php';
}

class UserProfile extends XFCP_UserProfile
{
    protected function _postSave()
    {
        parent::_postSave();
        ErrorBoundary::run(__METHOD__, function (): void {
            // XenForo also saves a stronger hash of the same password when someone logs in. Only a new
            // password moves this date, and so does signing out the other browsers.
            if ($this->isUpdate() && $this->isChanged(['password_date'])) {
                SessionsEnded::queue($this->user_id, AccountSession::isEndingOthers() ? SessionsEnded::SIGNED_OUT : SessionsEnded::PASSWORD_CHANGED);
            }
        }, __FILE__, __LINE__);
    }
}
