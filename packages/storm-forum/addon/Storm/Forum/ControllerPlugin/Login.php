<?php

declare(strict_types=1);

namespace Storm\Forum\ControllerPlugin;

use Storm\Forum\Service\AccountSession;
use Storm\Forum\Service\ErrorBoundary;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__) . '/Service/ErrorBoundary.php';
}

class Login extends XFCP_Login
{
    public function completeLogin(\XF\Entity\User $user, $remember)
    {
        $proven = ErrorBoundary::run(__METHOD__, static fn(): bool => AccountSession::takePasswordProof($user), __FILE__, __LINE__);
        $result = parent::completeLogin($user, $remember);
        ErrorBoundary::run(__METHOD__, static function () use ($user, $proven, $remember): void {
            AccountSession::completed($user, $proven, (bool) $remember);
        }, __FILE__, __LINE__);
        return $result;
    }

    public function logoutVisitor()
    {
        ErrorBoundary::run(__METHOD__, AccountSession::forget(...), __FILE__, __LINE__);
        return parent::logoutVisitor();
    }
}
