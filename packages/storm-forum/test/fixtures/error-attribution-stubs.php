<?php

declare(strict_types=1);

// XenForo and Symfony classes the error attribution test stands in for.

namespace XF\Mvc\Reply {
    if (!class_exists(Exception::class)) {
        class Exception extends \RuntimeException {}
    }
}

namespace XF {
    if (!class_exists(PrintableException::class)) {
        class PrintableException extends \RuntimeException {}
    }
}

namespace XF\Pub\Controller {
    if (!class_exists(AbstractController::class)) {
        class AbstractController {}
    }
}

namespace Storm\Forum\Pub\Controller {
    if (!class_exists(XFCP_Thread::class)) {
        class XFCP_Thread extends \XF\Pub\Controller\AbstractController
        {
            public object $appStub;
            public object $request;
            public function __construct()
            {
                $this->appStub = new class {
                    public function registry(): object
                    {
                        return new class {
                            public function get(string $key): mixed
                            {
                                return [];
                            }
                        };
                    }
                };
                $this->request = new class {
                    public function getRoutePath(): string
                    {
                        return 'threads/normal.999/';
                    }
                };
            }
            public function app(): object
            {
                return $this->appStub;
            }
            public function actionIndex(\XF\Mvc\ParameterBag $params)
            {
                throw new \RuntimeException('Unrelated XenForo core thread failure');
            }
        }
    }
}

namespace XF\Mvc {
    if (!class_exists(ParameterBag::class)) {
        class ParameterBag
        {
            public int $thread_id = 999;
            public int $page = 1;
        }
    }
}

namespace Storm\Forum\Cli\Command {
    if (!class_exists(InvalidAnnouncement::class)) {
        class InvalidAnnouncement extends \RuntimeException {}
    }
}

namespace Symfony\Component\Mailer\Exception {
    if (!class_exists(TransportException::class)) {
        class TransportException extends \RuntimeException {}
    }
}

namespace Symfony\Component\Mailer\Transport\Smtp {
    if (!class_exists(EsmtpTransport::class)) {
        class EsmtpTransport
        {
            public static bool $throwInHelo = false;
            public function triggerHelo(): void
            {
                $this->doHeloCommand();
            }
            protected function doHeloCommand(): void
            {
                if (self::$throwInHelo) {
                    throw new \Symfony\Component\Mailer\Exception\TransportException('External SMTP EHLO failure with secret=pw123');
                }
            }
            public function executeCommand(string $command, array $codes): string
            {
                return '250 OK';
            }
        }
    }
}
