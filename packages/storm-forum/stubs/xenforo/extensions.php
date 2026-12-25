<?php

// XenForo creates each XFCP_ class at runtime. It extends the class that
// addon/Storm/Forum/_data/class_extensions.xml names.

namespace Storm\Forum\Entity {
    class XFCP_Thread extends \XF\Entity\Thread {}

    class XFCP_User extends \XF\Entity\User {}
}

namespace Storm\Forum\Pub\Controller {
    class XFCP_Member extends \XF\Pub\Controller\MemberController {}

    class XFCP_Misc extends \XF\Pub\Controller\MiscController {}

    class XFCP_Thread extends \XF\Pub\Controller\ThreadController {}
}

namespace Storm\Forum\Service {
    class XFCP_UserMerge extends \XF\Service\User\MergeService {}
}
