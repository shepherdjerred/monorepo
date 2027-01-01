<?php

declare(strict_types=1);

namespace Storm\Forum\Entity;

use Storm\Forum\Service\AccountSession;
use Storm\Forum\Service\ErrorBoundary;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__) . '/Service/ErrorBoundary.php';
}

class UserAuth extends XFCP_UserAuth
{
    public function authenticate($password)
    {
        $accepted = parent::authenticate($password);
        ErrorBoundary::run(__METHOD__, function () use ($accepted): void {
            if ($accepted) {
                AccountSession::passwordAccepted($this->user_id);
            }
        }, __FILE__, __LINE__);
        return $accepted;
    }
}
