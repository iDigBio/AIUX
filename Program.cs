using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using prototype3.Data;
using prototype3.Controllers;
using prototype3.Models;

var builder = WebApplication.CreateBuilder(args);

// Add services to the container.
var connectionString = builder.Configuration.GetConnectionString("DefaultConnection") ?? throw new InvalidOperationException("Connection string 'DefaultConnection' not found.");
builder.Services.AddDbContext<ApplicationDbContext>(options =>
    options.UseSqlite(connectionString));
builder.Services.AddDatabaseDeveloperPageExceptionFilter();

builder.Services.AddDefaultIdentity<IdentityUser>(options => options.SignIn.RequireConfirmedAccount = true)
    .AddEntityFrameworkStores<ApplicationDbContext>();
builder.Services.AddControllersWithViews();

// Bind the "OpenSearch" section from appsettings.json
builder.Services.Configure<OpenSearchSettings>(
    builder.Configuration.GetSection("OpenSearch"));

// Typed client for OpenSearchController
builder.Services.AddHttpClient<OpenSearchController>(httpClient =>
{
    // Base URL of your OpenSearch 3 node or load balancer
    httpClient.BaseAddress = new Uri("http://10.13.44.83:9200/");
    // Add auth headers here if needed:
    // client.DefaultRequestHeaders.Authorization =
    //     new AuthenticationHeaderValue("Basic", Convert.ToBase64String(Encoding.UTF8.GetBytes("user:pass")));
});
// Typed client for OpenSearchController
builder.Services.AddHttpClient<GeoHexSearchController>(httpClient =>
{
    // Base URL of your OpenSearch 3 node or load balancer
    httpClient.BaseAddress = new Uri("http://10.13.44.83:9200/");
    // Add auth headers here if needed:
    // client.DefaultRequestHeaders.Authorization =
    //     new AuthenticationHeaderValue("Basic", Convert.ToBase64String(Encoding.UTF8.GetBytes("user:pass")));
});

var app = builder.Build();

// Configure the HTTP request pipeline.
if (app.Environment.IsDevelopment())
{
    app.UseMigrationsEndPoint();
}
else
{
    app.UseExceptionHandler("/Home/Error");
    // The default HSTS value is 30 days. You may want to change this for production scenarios, see https://aka.ms/aspnetcore-hsts.
    app.UseHsts();
}

app.UseHttpsRedirection();
app.UseStaticFiles();

app.UseRouting();

app.UseAuthorization();

app.MapControllerRoute(
    name: "default",
    pattern: "{controller=Home}/{action=Index}/{id?}");
app.MapRazorPages();

app.Run();
