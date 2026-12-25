<?php

declare(strict_types=1);

/**
 * A count or ID as an int. The database driver decides whether a query returns
 * it as an int or as a string of digits, so a strict comparison needs one type.
 */
function stormNativeInteger(mixed $value): int
{
    $integer = is_int($value) || is_string($value) ? filter_var($value, FILTER_VALIDATE_INT) : false;
    return $integer === false ? throw new RuntimeException('Expected an integer, got ' . var_export($value, true)) : $integer;
}
