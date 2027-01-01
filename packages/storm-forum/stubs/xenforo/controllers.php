<?php

namespace XF\Pub\Controller {
    abstract class AbstractController extends \XF\Mvc\Controller
    {
        protected function assertRegistrationRequired(): void {}
    }

    class AccountController extends AbstractController {}

    class MemberController extends AbstractController
    {
        /** @return \XF\Mvc\Reply\AbstractReply */
        public function actionIndex(\XF\Mvc\ParameterBag $params) {}

        /** @return \XF\Entity\User */
        protected function assertViewableUser(int $userId) {}
    }

    class MiscController extends AbstractController
    {
        /** @return \XF\Mvc\Reply\AbstractReply */
        public function actionStyle() {}
    }

    class RegisterController extends AbstractController
    {
        /** @return \XF\Mvc\Reply\AbstractReply */
        public function actionConnectedAccount(\XF\Mvc\ParameterBag $params) {}
    }

    class ThreadController extends AbstractController
    {
        /** @return \XF\Mvc\Reply\AbstractReply */
        public function actionIndex(\XF\Mvc\ParameterBag $params) {}

        /** @return \XF\Entity\Thread */
        protected function assertViewableThread(int $threadId) {}
    }
}
