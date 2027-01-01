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
    private bool $proven = false;

    protected function _preSave()
    {
        parent::_preSave();
        $this->proven = ErrorBoundary::run(__METHOD__, fn(): bool => $this->isUpdate()
            && $this->isChanged(['data'])
            && AccountSession::isProvenVisitor($this->user_id), __FILE__, __LINE__);
    }

    protected function _postSave()
    {
        parent::_postSave();
        ErrorBoundary::run(__METHOD__, function (): void {
            if ($this->proven) {
                AccountSession::passwordChanged($this->user_id);
            }
        }, __FILE__, __LINE__);
    }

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
