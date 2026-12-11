<?php
namespace Storm\Forum\Cli\Command;

/** A deterministic request rejection, distinct from publication infrastructure failures. */
final class InvalidAnnouncement extends \RuntimeException
{
}
