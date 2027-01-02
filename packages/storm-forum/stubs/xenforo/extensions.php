<?php

// XenForo creates each XFCP_ class at runtime. It extends the class that
// addon/Storm/Forum/_data/class_extensions.xml names.

namespace Storm\Forum\ControllerPlugin {
    class XFCP_Login extends \XF\ControllerPlugin\Login {}
}

namespace Storm\Forum\Entity {
    class XFCP_Thread extends \XF\Entity\Thread {}

    class XFCP_User extends \XF\Entity\User {}

    class XFCP_UserAuth extends \XF\Entity\UserAuth {}

    class XFCP_UserBan extends \XF\Entity\UserBan {}

    class XFCP_UserProfile extends \XF\Entity\UserProfile {}

    class XFCP_ConnectedAccountProvider extends \XF\Entity\ConnectedAccountProvider {}

    class XFCP_UserConnectedAccount extends \XF\Entity\UserConnectedAccount {}
}

namespace Storm\Forum\Pub\Controller {
    class XFCP_Member extends \XF\Pub\Controller\MemberController {}

    class XFCP_Misc extends \XF\Pub\Controller\MiscController {}

    class XFCP_Register extends \XF\Pub\Controller\RegisterController {}

    class XFCP_Thread extends \XF\Pub\Controller\ThreadController {}
}

namespace Storm\Forum\Service {
    class XFCP_UserMerge extends \XF\Service\User\MergeService {}
}
