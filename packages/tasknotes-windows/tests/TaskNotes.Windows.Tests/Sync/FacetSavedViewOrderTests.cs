using System.Net;
using System.Text.Json;
using TaskNotes.Protocol;
using TaskNotes.Windows.Host;
using Task = System.Threading.Tasks.Task;

namespace TaskNotes.Windows.Tests;

/// <summary>Covers saved-view projection and reordering when synced ItemOrder exceeds 32-bit int bounds.</summary>
[TestClass]
public sealed class FacetSavedViewOrderTests
{
    /// <summary>Gets or sets the MSTest execution context.</summary>
    public required TestContext TestContext { get; set; }

    /// <summary>Out-of-range double ItemOrder values do not throw OverflowException under CheckForOverflowUnderflow.</summary>
    [TestMethod]
    public async Task OutOfRangeItemOrderProjectsAndReordersWithoutOverflow()
    {
        ManualClock clock = new();
        RecordingHttpHandler handler = new();
        using HttpClient http = new(handler);
        using TemporaryDirectory directory = new();

        Filter normal = new(
            Id: "filter-normal",
            UserId: ProtocolTestFactory.UserId,
            Name: "Normal",
            Query: "today",
            Color: "#246FE0",
            ItemOrder: 1,
            IsFavorite: false,
            IsDeleted: false
        );
        Filter overflow = new(
            Id: "filter-overflow",
            UserId: ProtocolTestFactory.UserId,
            Name: "Overflow",
            Query: "p1",
            Color: "#246FE0",
            ItemOrder: 2147483648.0,
            IsFavorite: false,
            IsDeleted: false
        );
        handler.Responder = (_, _) =>
            Task.FromResult(
                RecordingHttpHandler.JsonResponse(
                    HttpStatusCode.OK,
                    JsonSerializer.Serialize(
                        ProtocolTestFactory.EmptySyncResponse(
                            syncToken: "seq:2",
                            fullSync: true,
                            filters: [normal, overflow]
                        ),
                        FacetProtocolJson.Options
                    )
                )
            );

        await using FacetSyncStore store = new(directory.Path, http, clock);
        await store.ReconfigureAsync("https://one.example", "tok-1", TestContext.CancellationToken);

        Assert.HasCount(2, store.State.SavedViews);
        Assert.AreEqual("filter-normal", store.State.SavedViews[0].Id);
        Assert.AreEqual("filter-overflow", store.State.SavedViews[1].Id);
        Assert.AreEqual(1, store.State.SavedViews[1].Order);

        await store.MoveSavedViewAsync("filter-overflow", 0, TestContext.CancellationToken);
        Assert.AreEqual("filter-overflow", store.State.SavedViews[0].Id);
        Assert.AreEqual(0, store.State.SavedViews[0].Order);
    }
}
