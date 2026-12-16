-- Company-side transaction for a verified server receipt, minor units throughout.
-- EXAMPLE_HALL is a distinct accounting channel; spectator and test orders cannot match.
SET NOCOUNT ON;
SET XACT_ABORT ON;
USE QPTreasureDB;
BEGIN TRY
 IF @uid IS NULL OR @uid<=0 THROW 51001,'invalid member',1;
 BEGIN TRAN;
 DECLARE @resource nvarchar(128)=CONCAT(N'ExampleWalletLock:',@uid);
 DECLARE @lock int, @status int, @held bigint, @prior varchar(128), @points bigint;
 EXEC @lock=sys.sp_getapplock @Resource=@resource,
      @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=2500;
 IF @lock<0 THROW 51000,'wallet busy',1;
 IF @ref IS NULL OR LEN(@ref)<>32 OR LEFT(@ref,2)<>'BA'
    OR @digest IS NULL OR LEN(@digest)<>64 OR @digest COLLATE Latin1_General_BIN2 LIKE '%[^a-f0-9]%'
    THROW 51001,'invalid settlement reference',1;
 SELECT @status=Status,@held=Score,@prior=SettlementId,@points=SettlementPoints
   FROM dbo.ExampleTransfer WITH(UPDLOCK,HOLDLOCK)
   WHERE TransferNo=@ref AND UserID=@uid AND Direction=1 AND ApiCode='EXAMPLE_HALL';
 IF @status IS NULL OR (@held<>@signedHeld OR @held<100 OR @held%100<>0) OR @status NOT IN(0,1)
    THROW 51002,'unmatched original order',1;
 IF @stake IS NULL OR @payout IS NULL OR @returned IS NULL
    OR @stake<0 OR @payout<0 OR @returned<0 OR CAST(@payout AS decimal(38,0))>CAST(@stake AS decimal(38,0))*21
    OR (@stake=0 AND @payout<>0) OR @returned<>@held-@stake+@payout OR @returned%100<>0
    THROW 51003,'inconsistent amounts',1;
 DECLARE @memo nvarchar(80)=N'BJHK:'+@ref;
 IF (SELECT COUNT_BIG(*) FROM ExampleLedger.dbo.ChannelEntries
     WHERE UserID=@uid AND Remark=@memo AND Atype=110 AND Score=-@held)<>1
    THROW 51004,'original debit mismatch',1;
 IF @status=0 BEGIN
    IF EXISTS(SELECT 1 FROM ExampleLedger.dbo.ChannelEntries
              WHERE UserID=@uid AND Remark=@memo AND Atype=112)
       THROW 51005,'prior credit requires reconciliation',1;
    UPDATE dbo.ExampleWallet SET Score=Score+@returned WHERE UserID=@uid;
    IF @@ROWCOUNT<>1 THROW 51006,'missing wallet',1;
    INSERT ExampleLedger.dbo.ChannelEntries(ChannelID,AID,UserID,Atype,Score,Remark)
        VALUES(0,0,@uid,112,@returned,@memo);
    INSERT ExampleAudit.dbo.BalanceChanges(UserID,SwapScore,Score,Insure,OptType,ClientIP,OrderID,Note)
        SELECT UserID,@returned,Score,InsureScore,114,'',@ref,N'海外百家乐 原单结算'
        FROM dbo.ExampleWallet WHERE UserID=@uid;
    UPDATE dbo.ExampleTransfer SET Status=1,SettlementId=@digest,
        SettlementPoints=@returned/100,UpdatedAt=SYSUTCDATETIME()
        WHERE TransferNo=@ref AND ApiCode='EXAMPLE_HALL' AND UserID=@uid AND Status=0;
    IF @@ROWCOUNT<>1 THROW 51007,'order changed',1;
 END ELSE IF @prior IS NULL OR @prior<>@digest OR @points IS NULL OR @points<>@returned/100
    THROW 51008,'conflicting replay',1;
 IF (SELECT COUNT_BIG(*) FROM ExampleLedger.dbo.ChannelEntries
     WHERE UserID=@uid AND Remark=@memo AND Atype=112 AND Score=@returned)<>1
    THROW 51009,'credit mismatch',1;
 DECLARE @balance bigint=(SELECT Score FROM dbo.ExampleWallet WHERE UserID=@uid);
 COMMIT;
 SELECT @ref originalOrder,@digest receiptId,@returned returnedMinor,@balance availableMinor;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK;
 THROW;
END CATCH
