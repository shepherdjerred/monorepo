<?php

declare(strict_types=1);

namespace Storm\Forum\ConnectedAccount\ProviderData;

use Storm\Forum\Service\AccountSignIn;
use XF\ConnectedAccount\ProviderData\AbstractProviderData;

/** Gives no email address, so a new member has to enter and confirm one. */
class StormAccount extends AbstractProviderData
{
    public function getDefaultEndpoint()
    {
        return 'oauth/userinfo';
    }

    /**
     * XenForo reads this at every step that signs in, links or registers, so it
     * is where staff are refused, even if they were promoted between two steps.
     */
    public function getProviderKey()
    {
        $subject = $this->requestFromEndpoint('sub');
        if (!is_string($subject) || $subject === '') {
            throw new \UnexpectedValueException('The Storm account reply has no subject');
        }
        $memberId = $this->requestFromEndpoint('forum_user_id');
        if ($memberId !== null && (!is_int($memberId) || $memberId < 1)) {
            throw new \UnexpectedValueException('The Storm account reply names no valid forum member');
        }
        AccountSignIn::admit($subject, $memberId);
        return $subject;
    }

    /** @return mixed */
    public function getUsername()
    {
        return $this->requestFromEndpoint('username');
    }
}
