<?php

declare(strict_types=1);

namespace Storm\Forum\Pub\Controller;

use Storm\Forum\Service\AccountSession;
use Storm\Forum\Service\AccountSignIn;

/**
 * Where the account site sends a member who has just removed their link, so that
 * whoever used it does not stay signed in.
 *
 * The session alone decides who this is for, and XenForo checks the form.
 */
final class SignOutOthers extends \XF\Pub\Controller\AbstractController
{
    use PrivatePage;

    private function reply(): \XF\Mvc\Reply\AbstractReply
    {
        if (!AccountSignIn::everUsed()) {
            return $this->notFound();
        }
        $user = \XF::visitor();
        if ($user->user_id === 0) {
            $here = $this->buildLink('canonical:storm-sign-out-others');
            return $this->redirect($this->buildLink('login', null, ['_xfRedirect' => $here]));
        }
        // A session from a stolen link must not be able to sign its owner out.
        if (!AccountSession::beganWithPassword($user->user_id)) {
            return $this->error('Log out, then log in with your forum password and open this page again.', 403);
        }
        $done = $this->isPost();
        if ($done && !AccountSession::endOthers($user, $this->plugin('XF:Login'))) {
            return $this->error('Your other browsers were signed out less than a minute ago. Wait a minute, then try again.', 429);
        }
        return $this->view('Storm\Forum:SignOutOthers', 'storm_sign_out_others', ['done' => $done]);
    }
}
