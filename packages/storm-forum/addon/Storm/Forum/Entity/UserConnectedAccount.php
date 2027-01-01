<?php

declare(strict_types=1);

namespace Storm\Forum\Entity;

use Storm\Forum\Service\AccountSignIn;
use Storm\Forum\Service\ErrorBoundary;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__) . '/Service/ErrorBoundary.php';
}

class UserConnectedAccount extends XFCP_UserConnectedAccount
{
    protected function _postSave()
    {
        parent::_postSave();
        ErrorBoundary::run(__METHOD__, function (): void {
            // XenForo also saves the row at each sign-in, which changes nothing worth reporting.
            $linked = !$this->isUpdate() || $this->isChanged(['user_id', 'provider_key']);
            if (!$linked || $this->provider !== AccountSignIn::PROVIDER_ID || AccountSignIn::origin() === null) {
                return;
            }
            [$subject, $userId] = [$this->provider_key, $this->user_id];
            AccountSignIn::queueNotice($subject, $userId);
            \XF::runLater(static function () use ($subject, $userId): void {
                ErrorBoundary::run(__METHOD__, static fn() => AccountSignIn::announce($subject, $userId), __FILE__, __LINE__);
            });
        }, __FILE__, __LINE__);
    }
}
