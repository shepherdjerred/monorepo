<?php

declare(strict_types=1);

namespace Storm\Forum\Pub\Controller;

use Storm\Forum\Service\AccountSession;
use Storm\Forum\Service\AccountSignIn;

/** Tells the Storm account site who is signed in here, with a pass that lasts a minute. */
final class AccountPass extends \XF\Pub\Controller\AbstractController
{
    use PrivatePage;

    private function reply(): \XF\Mvc\Reply\AbstractReply
    {
        $origin = AccountSignIn::origin();
        $state = $this->filter('state', 'str');
        if ($origin === null || preg_match('/^[A-Za-z0-9_-]{43}$/D', $state) !== 1) {
            return $this->notFound();
        }
        $user = \XF::visitor();
        if ($user->user_id === 0) {
            // assertRegistrationRequired() shows a login page that forgets where to return.
            $here = $this->buildLink('canonical:storm-account-pass', null, ['state' => $state]);
            return $this->redirect($this->buildLink('login', null, ['_xfRedirect' => $here]));
        }
        // XenForo shows a security-locked member a page of its own before this. Checked again here to be sure.
        if ($user->is_banned || $user->user_state !== 'valid' || $user->security_lock !== '') {
            return $this->noPermission();
        }
        if (!AccountSession::beganWithPassword($user->user_id)) {
            return $this->error('Log out, then log in with your forum password to continue.', 403);
        }
        $pass = AccountSignIn::issuePass($user, $state);
        return $this->redirect($origin . '/login/forum/callback?pass=' . $pass);
    }
}
