using System.Text.Json;
using TaskNotes.Windows.Host;

namespace TaskNotes.Windows.Tests;

/// <summary>Holds the scrubber to the cases every language's copy must pass.</summary>
[TestClass]
public sealed class ErrorScrubberTests
{
    private static JsonDocument SharedCases()
    {
        using var stream = typeof(ErrorScrubberTests).Assembly.GetManifestResourceStream(
            "ScrubCases.json"
        ) ?? throw new InvalidOperationException("The shared scrub cases are not embedded.");
        return JsonDocument.Parse(stream);
    }

    /// <summary>Verifies the shared text cases, and that scrubbing twice changes nothing.</summary>
    [TestMethod]
    public void PassesSharedTextCases()
    {
        using var cases = SharedCases();
        var text = cases.RootElement.GetProperty("text");
        Assert.AreNotEqual(0, text.GetArrayLength());
        foreach (var example in text.EnumerateArray())
        {
            var name = example.GetProperty("name").GetString();
            var output = example.GetProperty("output").GetString()!;
            var input = example.GetProperty("input").GetString()!;
            Assert.AreEqual(output, ErrorScrubber.ScrubText(input), name);
            Assert.AreEqual(output, ErrorScrubber.ScrubText(output), name);
        }
    }

    /// <summary>Verifies the shared key names.</summary>
    [TestMethod]
    public void PassesSharedKeyCases()
    {
        using var cases = SharedCases();
        foreach (var (group, isSecret) in new[] { ("secret", true), ("plain", false) })
        {
            var keys = cases.RootElement.GetProperty("keys").GetProperty(group);
            Assert.AreNotEqual(0, keys.GetArrayLength());
            foreach (var key in keys.EnumerateArray().Select(key => key.GetString()!))
            {
                Assert.AreEqual(isSecret, ErrorScrubber.IsSecretKey(key), key);
            }
        }
    }

    /// <summary>Verifies long text is cut without splitting a character.</summary>
    [TestMethod]
    public void CutsLongTextBetweenCharacters()
    {
        var scrubbed = ErrorScrubber.ScrubText("a" + string.Concat(Enumerable.Repeat("😀", 5000)));
        Assert.IsTrue(scrubbed.EndsWith("😀… [truncated]", StringComparison.Ordinal));
    }

    /// <summary>Verifies hostile text is scanned once.</summary>
    [TestMethod]
    [DataRow("a=")]
    [DataRow("a")]
    [DataRow("password=\\\"")]
    public void ScansHostileTextOnce(string part)
    {
        var text = string.Concat(Enumerable.Repeat(part, 200_000 / part.Length));
        Assert.AreNotEqual("", ErrorScrubber.ScrubAssignments(text));
    }
}
