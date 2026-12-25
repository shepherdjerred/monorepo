<?php

// The parts of the open-source libraries XenForo bundles that this code uses.
// Only the installed forum knows their versions, so they are declared here too.

namespace League\Flysystem {
    class MountManager
    {
        /** @return resource|false */
        public function readStream(string $path) {}
    }
}

namespace Symfony\Component\Console {
    use Symfony\Component\Console\Command\Command;
    use Symfony\Component\Console\Input\InputInterface;
    use Symfony\Component\Console\Output\OutputInterface;

    class Application
    {
        public function __construct(string $name = 'UNKNOWN', string $version = 'UNKNOWN') {}

        public function setAutoExit(bool $boolean): void {}

        public function setCatchExceptions(bool $boolean): void {}

        public function find(string $name): Command {}

        public function run(?InputInterface $input = null, ?OutputInterface $output = null): int {}
    }
}

namespace Symfony\Component\Console\Command {
    use Symfony\Component\Console\Input\InputInterface;
    use Symfony\Component\Console\Output\OutputInterface;

    class Command
    {
        /** @return void */
        protected function configure() {}

        /** @return int */
        protected function execute(InputInterface $input, OutputInterface $output) {}

        public function run(InputInterface $input, OutputInterface $output): int {}

        /** @return $this */
        public function setName(string $name): static {}

        /** @return $this */
        public function setDescription(string $description): static {}

        /** @return $this */
        public function addOption(string $name, ?string $shortcut = null, ?int $mode = null, string $description = '', mixed $default = null): static {}
    }
}

namespace Symfony\Component\Console\Input {
    interface InputInterface
    {
        public function getOption(string $name): mixed;

        /** @return void */
        public function setInteractive(bool $interactive);
    }

    interface StreamableInputInterface extends InputInterface
    {
        /** @param resource $stream */
        public function setStream($stream): void;

        /** @return resource|null */
        public function getStream();
    }

    class ArrayInput implements StreamableInputInterface
    {
        /** @param array<mixed> $parameters */
        public function __construct(array $parameters) {}

        public function getOption(string $name): mixed {}

        public function setInteractive(bool $interactive): void {}

        public function setStream($stream): void {}

        public function getStream() {}
    }

    class InputOption
    {
        public const VALUE_NONE = 1;
        public const VALUE_REQUIRED = 2;
    }
}

namespace Symfony\Component\Console\Output {
    interface OutputInterface
    {
        /**
         * @param string|iterable<string> $messages
         * @return void
         */
        public function writeln(string|iterable $messages);
    }

    abstract class Output implements OutputInterface
    {
        public function writeln(string|iterable $messages): void {}
    }

    class BufferedOutput extends Output
    {
        public function fetch(): string {}
    }

    class ConsoleOutput extends Output {}

    class NullOutput extends Output {}
}

namespace Symfony\Component\Mailer\Exception {
    class TransportException extends \RuntimeException {}
}

namespace Symfony\Component\Mailer\Transport {
    interface TransportInterface
    {
        public function send(\Symfony\Component\Mime\Email $message): mixed;
    }
}

namespace Symfony\Component\Mailer\Transport\Smtp {
    class EsmtpTransport implements \Symfony\Component\Mailer\Transport\TransportInterface
    {
        public function __construct(string $host = 'localhost', int $port = 0, ?bool $tls = null) {}

        public function send(\Symfony\Component\Mime\Email $message): mixed {}

        /** @return $this */
        public function setUsername(string $username): static {}

        /** @return $this */
        public function setPassword(string $password): static {}

        protected function doHeloCommand(): void {}

        /** @param array<int> $codes */
        public function executeCommand(string $command, array $codes): string {}
    }
}

namespace Symfony\Component\Mime {
    class Email
    {
        /** @return $this */
        public function from(string ...$addresses): static {}

        /** @return $this */
        public function to(string ...$addresses): static {}

        /** @return $this */
        public function text(string $body): static {}
    }
}
